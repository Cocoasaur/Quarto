(function () {
    if (window.QuartoNotificationSound) return;

    const AudioContextCtor = window.AudioContext || window.webkitAudioContext || null;
    const AudioCtor = window.Audio || null;
    const UNLOCK_EVENTS = ['pointerdown', 'keydown', 'touchstart'];
    const DEFAULT_MIN_INTERVAL_MS = 1200;
    const PRE_GAIN = 1.35;
    const MASTER_GAIN = 1.55;
    const SCRIPT_URL = document.currentScript?.src
        || Array.from(document.getElementsByTagName('script'))
            .map((script) => String(script?.src || '').trim())
            .find((src) => src.includes('/js/shared/notification-sound.js') || src.endsWith('js/shared/notification-sound.js'))
        || '';
    const NOTIFICATION_SOUND_URL = SCRIPT_URL
        ? new URL('../../assets/notification-sounds/quarto-notification.wav', SCRIPT_URL).href
        : new URL('../assets/notification-sounds/quarto-notification.wav', window.location.href).href;

    let audioContext = null;
    let outputNode = null;
    let audioBuffer = null;
    let audioBufferPromise = null;
    let fallbackAudio = null;
    const activeFallbackPlayers = new Set();
    let unlockBound = false;
    let lastPlayedAt = 0;
    let loadWarningShown = false;

    function isSupported() {
        return Boolean(AudioContextCtor || AudioCtor);
    }

    function ensureAudioContext() {
        if (!AudioContextCtor) return null;
        if (!audioContext) {
            audioContext = new AudioContextCtor();
        }
        return audioContext;
    }

    function ensureFallbackAudio() {
        if (!AudioCtor) return null;
        if (!fallbackAudio) {
            fallbackAudio = new AudioCtor(NOTIFICATION_SOUND_URL);
            fallbackAudio.preload = 'auto';
            fallbackAudio.volume = 1;
        }
        return fallbackAudio;
    }

    function ensureOutputNode(context) {
        if (!context) return null;
        if (outputNode) return outputNode;

        const inputGain = context.createGain();
        const compressor = context.createDynamicsCompressor();
        const masterGainNode = context.createGain();

        inputGain.gain.setValueAtTime(PRE_GAIN, context.currentTime);

        compressor.threshold.setValueAtTime(-24, context.currentTime);
        compressor.knee.setValueAtTime(18, context.currentTime);
        compressor.ratio.setValueAtTime(3.5, context.currentTime);
        compressor.attack.setValueAtTime(0.003, context.currentTime);
        compressor.release.setValueAtTime(0.14, context.currentTime);

        masterGainNode.gain.setValueAtTime(MASTER_GAIN, context.currentTime);

        inputGain.connect(compressor);
        compressor.connect(masterGainNode);
        masterGainNode.connect(context.destination);

        outputNode = inputGain;
        return outputNode;
    }

    function logLoadWarning(error) {
        if (loadWarningShown) return;
        loadWarningShown = true;
        console.warn('Failed to load notification sound asset:', error);
    }

    function decodeAudioDataCompat(context, arrayBuffer) {
        if (!context?.decodeAudioData || !arrayBuffer) {
            return Promise.resolve(null);
        }

        const bufferCopy = arrayBuffer.slice(0);

        try {
            const result = context.decodeAudioData(bufferCopy);
            if (result && typeof result.then === 'function') {
                return result;
            }
        } catch (_) {
            // Fall through to callback style below.
        }

        return new Promise((resolve, reject) => {
            try {
                context.decodeAudioData(bufferCopy, resolve, reject);
            } catch (error) {
                reject(error);
            }
        });
    }

    function loadAudioBuffer() {
        if (audioBuffer) return Promise.resolve(audioBuffer);
        if (audioBufferPromise) return audioBufferPromise;

        const context = ensureAudioContext();
        if (!context) return Promise.resolve(null);

        audioBufferPromise = fetch(NOTIFICATION_SOUND_URL, { cache: 'force-cache' })
            .then((response) => {
                if (!response.ok) {
                    throw new Error(`HTTP ${response.status}`);
                }
                return response.arrayBuffer();
            })
            .then((arrayBuffer) => decodeAudioDataCompat(context, arrayBuffer))
            .then((decodedBuffer) => {
                audioBuffer = decodedBuffer || null;
                return audioBuffer;
            })
            .catch((error) => {
                logLoadWarning(error);
                return null;
            })
            .finally(() => {
                audioBufferPromise = null;
            });

        return audioBufferPromise;
    }

    async function prime() {
        const context = ensureAudioContext();
        if (context) {
            try {
                if (context.state === 'suspended') {
                    await context.resume();
                }
            } catch (_) {
                // Ignore resume failures here and allow fallback audio.
            }
        }

        const fallback = ensureFallbackAudio();
        if (fallback) {
            try {
                fallback.load();
            } catch (_) {
                // Ignore preload issues for fallback media element.
            }
        }

        const loadedBuffer = await loadAudioBuffer().catch((error) => {
            logLoadWarning(error);
            return null;
        });

        if (loadedBuffer) return true;
        return Boolean(fallback || (context && context.state === 'running'));
    }

    function removeUnlockListeners() {
        UNLOCK_EVENTS.forEach((eventName) => {
            window.removeEventListener(eventName, handleUnlockAttempt, true);
        });
    }

    function bindUnlockListeners() {
        if (unlockBound || (!AudioContextCtor && !AudioCtor)) return;
        unlockBound = true;

        UNLOCK_EVENTS.forEach((eventName) => {
            window.addEventListener(eventName, handleUnlockAttempt, true);
        });
    }

    async function handleUnlockAttempt() {
        const unlocked = await prime();
        if (unlocked) {
            removeUnlockListeners();
        }
    }

    async function playViaAudioBuffer() {
        const context = ensureAudioContext();
        if (!context) return false;

        try {
            if (context.state !== 'running') {
                await context.resume();
            }
        } catch (_) {
            return false;
        }

        if (context.state !== 'running') return false;

        const buffer = await loadAudioBuffer();
        if (!buffer) return false;

        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(ensureOutputNode(context) || context.destination);
        source.start();

        source.addEventListener('ended', () => {
            try {
                source.disconnect();
            } catch (_) {
                // Ignore cleanup errors.
            }
        }, { once: true });

        return true;
    }

    async function playViaHtmlAudio() {
        const prototype = ensureFallbackAudio();
        if (!prototype) return false;

        let player = null;
        try {
            player = prototype.cloneNode(true);
            player.volume = 1;
            player.preload = 'auto';
            activeFallbackPlayers.add(player);
            player.addEventListener('ended', () => {
                activeFallbackPlayers.delete(player);
            }, { once: true });
            const playResult = player.play();
            if (playResult && typeof playResult.then === 'function') {
                await playResult;
            }
            return true;
        } catch (error) {
            if (player) {
                activeFallbackPlayers.delete(player);
            }
            console.warn('Failed to play fallback notification sound:', error);
            return false;
        }
    }

    async function playPing(options = {}) {
        const minIntervalMs = Number(options.minIntervalMs) > 0
            ? Number(options.minIntervalMs)
            : DEFAULT_MIN_INTERVAL_MS;
        const nowMs = Date.now();

        if ((nowMs - lastPlayedAt) < minIntervalMs) {
            return false;
        }

        let played = await playViaAudioBuffer();
        if (!played) {
            played = await playViaHtmlAudio();
        }

        if (played) {
            lastPlayedAt = nowMs;
        }

        return played;
    }

    bindUnlockListeners();
    window.addEventListener('focus', () => {
        void prime();
    }, { passive: true });

    window.QuartoNotificationSound = {
        isSupported,
        isReady: () => Boolean(audioBuffer || ensureFallbackAudio()),
        getAssetUrl: () => NOTIFICATION_SOUND_URL,
        playPing,
        prime,
    };
})();
