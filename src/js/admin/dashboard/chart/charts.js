/* ============================================
   QUARTO - Chart Initialization & Logic
   ============================================ */

const chartRegistry = {
    revenue: {
        canvasId: 'revenueChart',
        label: 'Revenue',
        suffix: '₱',
        isPercent: false,
        borderColor: '#10b981',
        backgroundColor: 'rgba(16, 185, 129, 0.1)',
        pointBackgroundColor: '#10b981',
        pointHoverBackgroundColor: '#059669',
    },
    occupancy: {
        canvasId: 'occupancyChart',
        label: 'Occupancy Rate',
        suffix: '%',
        isPercent: true,
        borderColor: '#3b82f6',
        backgroundColor: 'rgba(59, 130, 246, 0.1)',
        pointBackgroundColor: '#3b82f6',
        pointHoverBackgroundColor: '#2563eb',
    },
    payment: {
        canvasId: 'paymentChart',
        label: 'Payments Made',
        suffix: '',
        isPercent: false,
        borderColor: '#ef4444',
        backgroundColor: 'rgba(239, 68, 68, 0.1)',
        pointBackgroundColor: '#ef4444',
        pointHoverBackgroundColor: '#dc2626',
    },
};

const chartState = {
    revenue: { period: 'week', offset: 0 },
    occupancy: { period: 'week', offset: 0 },
    payment: { period: 'week', offset: 0 },
};

const chartInstances = {
    revenue: null,
    occupancy: null,
    payment: null,
};

function getChartOptions(suffix = '', isPercent = false) {
    return {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
            legend: { display: false },
            tooltip: {
                backgroundColor: 'rgba(0, 0, 0, 0.8)',
                padding: 12,
                titleFont: { size: 14, weight: 'bold' },
                bodyFont: { size: 13 },
                callbacks: {
                    label(context) {
                        let label = context.dataset.label || '';
                        if (label) label += ': ';

                        const value = context.parsed.y;
                        if (value === null) return label;

                        if (isPercent) {
                            return `${label}${Number(value || 0).toFixed(1)}${suffix}`;
                        }

                        return `${label}${suffix}${Number(value || 0).toLocaleString()}`;
                    }
                }
            }
        },
        scales: {
            y: {
                beginAtZero: true,
                max: isPercent ? 100 : undefined,
                grid: { color: 'rgba(0, 0, 0, 0.05)' },
                ticks: {
                    callback(value) {
                        if (isPercent) return `${value}${suffix}`;
                        return `${suffix}${Number(value || 0).toLocaleString()}`;
                    }
                }
            },
            x: { grid: { display: false } }
        },
        interaction: { intersect: false, mode: 'index' }
    };
}

function getChartCard(chartType) {
    return document.querySelector(`.chart-card[data-chart="${chartType}"]`);
}

function getChartDataset(chartType, chartData) {
    const config = chartRegistry[chartType];
    const useFill = chartType === 'occupancy' ? !chartData.allZero : true;

    return [{
        label: config.label,
        data: chartData.data,
        borderColor: config.borderColor,
        backgroundColor: config.backgroundColor,
        borderWidth: 3,
        tension: 0.4,
        clip: 20,
        spanGaps: true,
        fill: useFill,
        pointRadius: 6,
        pointHoverRadius: 8,
        pointBackgroundColor: config.pointBackgroundColor,
        pointBorderColor: '#fff',
        pointBorderWidth: 2,
        pointHoverBackgroundColor: config.pointHoverBackgroundColor,
        pointHoverBorderColor: '#fff'
    }];
}

function syncChartControls(chartType, chartData) {
    const state = chartState[chartType];
    const card = getChartCard(chartType);
    if (!card) return;

    card.querySelectorAll('.chart-btn[data-period]').forEach((button) => {
        button.classList.toggle('active', button.dataset.period === state.period);
    });

    const rangeLabel = card.querySelector('[data-chart-range]');
    if (rangeLabel) {
        rangeLabel.textContent = chartData?.rangeLabel || '';
    }

    const nextButton = card.querySelector('.chart-nav-btn[data-direction="next"]');
    if (nextButton) {
        nextButton.disabled = state.offset <= 0;
    }
}

function renderChart(chartType) {
    const config = chartRegistry[chartType];
    const state = chartState[chartType];
    const canvas = document.getElementById(config.canvasId);
    if (!canvas || typeof Chart === 'undefined') return;

    const chartData = getChartData(chartType, state.period, { offset: state.offset });
    const datasets = getChartDataset(chartType, chartData);
    const chart = chartInstances[chartType];

    if (!chart) {
        const ctx = canvas.getContext('2d');
        chartInstances[chartType] = new Chart(ctx, {
            type: 'line',
            data: {
                labels: chartData.labels,
                datasets,
            },
            options: getChartOptions(config.suffix, config.isPercent)
        });
    } else {
        chart.data.labels = chartData.labels;
        chart.data.datasets = datasets;
        chart.options = getChartOptions(config.suffix, config.isPercent);
        chart.update();
    }

    syncChartControls(chartType, chartData);
}

function setChartPeriod(chartType, period) {
    if (!chartState[chartType]) return;
    chartState[chartType].period = ['week', 'month', 'year'].includes(String(period || '').toLowerCase())
        ? String(period).toLowerCase()
        : 'week';
    chartState[chartType].offset = 0;
    renderChart(chartType);
}

function moveChartPeriod(chartType, direction) {
    if (!chartState[chartType]) return;

    if (direction === 'prev') {
        chartState[chartType].offset += 1;
        renderChart(chartType);
        return;
    }

    chartState[chartType].offset = Math.max(0, chartState[chartType].offset - 1);
    renderChart(chartType);
}

function initCharts() {
    Object.keys(chartRegistry).forEach((chartType) => {
        renderChart(chartType);
    });
}

window.updateChart = function (chartType, period) {
    setChartPeriod(chartType, period);
};

window.updateAllCharts = function () {
    try {
        Object.keys(chartRegistry).forEach((chartType) => {
            renderChart(chartType);
        });
    } catch (error) {
        console.error('Could not update all charts.', error);
    }
};

document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.chart-btn[data-chart][data-period]').forEach((button) => {
        button.addEventListener('click', () => {
            setChartPeriod(button.dataset.chart, button.dataset.period);
        });
    });

    document.querySelectorAll('.chart-nav-btn[data-chart][data-direction]').forEach((button) => {
        button.addEventListener('click', () => {
            if (button.disabled) return;
            moveChartPeriod(button.dataset.chart, button.dataset.direction);
        });
    });

    initCharts();
});
