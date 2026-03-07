const { onCall, HttpsError } = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");

initializeApp();

const db = getFirestore();
const REGION = "asia-southeast1";
const COLLECTIONS = {
  ADMINS: "admins",
  TENANTS: "tenants",
  MANAGED_TENANTS: "managed_tenants",
  PENDING_APPLICATION: "pendingApplication",
  PENDING_APPLICATION_ALIAS: "pendingApprovals",
  META: "_meta",
};

function normalizeText(value, maxLength = 160) {
  return String(value || "").trim().slice(0, maxLength);
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function deriveNameFromDisplayName(displayName) {
  const raw = normalizeText(displayName, 160);
  if (!raw) return { firstName: "", lastName: "" };

  const parts = raw.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0], lastName: "" };

  return {
    firstName: parts[0],
    lastName: parts.slice(1).join(" "),
  };
}

function deriveNameFromEmail(email) {
  const localPart = normalizeEmail(email).split("@")[0] || "";
  const cleaned = normalizeText(localPart.replace(/[._-]+/g, " "), 160);
  if (!cleaned) return { firstName: "", lastName: "" };

  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0], lastName: "" };

  return {
    firstName: parts[0],
    lastName: parts.slice(1).join(" "),
  };
}

async function assertAdmin(uid) {
  const adminSnap = await db.collection(COLLECTIONS.ADMINS).doc(uid).get();
  if (!adminSnap.exists) {
    throw new HttpsError("permission-denied", "Admin access required.");
  }
}

async function resolveTenantUid(pendingId, pendingData) {
  const explicitUid = normalizeText(pendingData?.uid, 160);
  if (explicitUid) return explicitUid;

  const email = normalizeEmail(pendingData?.email);
  if (email) {
    try {
      const userRecord = await getAuth().getUserByEmail(email);
      if (userRecord?.uid) {
        return userRecord.uid;
      }
    } catch (error) {
      logger.warn("Could not resolve auth uid by email for pending application", {
        pendingId,
        email,
        error: error?.message || String(error),
      });
    }
  }

  return normalizeText(pendingId, 160);
}

exports.submitPendingApplication = onCall({ region: REGION }, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "You must be signed in.");
  }

  const uid = request.auth.uid;
  const token = request.auth.token || {};

  let authUser = null;
  try {
    authUser = await getAuth().getUser(uid);
  } catch (error) {
    logger.error("Failed to read auth user during pending submission", {
      uid,
      error: error?.message || String(error),
    });
    throw new HttpsError("internal", "Unable to verify account state.");
  }

  const verified = Boolean(authUser?.emailVerified || token.email_verified);
  if (!verified) {
    throw new HttpsError("failed-precondition", "Email must be verified first.");
  }

  const email = normalizeEmail(authUser?.email || token.email || request.data?.email);
  if (!email) {
    throw new HttpsError("failed-precondition", "Missing verified email.");
  }

  const pendingRef = db.collection(COLLECTIONS.PENDING_APPLICATION).doc(uid);
  const pendingAliasRef = db.collection(COLLECTIONS.PENDING_APPLICATION_ALIAS).doc(uid);
  const tenantRef = db.collection(COLLECTIONS.TENANTS).doc(uid);

  const [pendingSnap, pendingAliasSnap, tenantSnap] = await Promise.all([
    pendingRef.get(),
    pendingAliasRef.get(),
    tenantRef.get(),
  ]);

  const existingPendingSnap = pendingSnap.exists ? pendingSnap : pendingAliasSnap;
  const pendingData = existingPendingSnap.exists ? existingPendingSnap.data() || {} : {};
  const tenantData = tenantSnap.exists ? tenantSnap.data() || {} : {};
  const displayNameParts = deriveNameFromDisplayName(token.name);
  const emailNameParts = deriveNameFromEmail(email);

  const firstName = normalizeText(
    request.data?.firstName ||
      pendingData.firstName ||
      tenantData.firstName ||
      displayNameParts.firstName ||
      emailNameParts.firstName ||
      "Tenant",
    80
  );

  const lastName = normalizeText(
    request.data?.lastName ||
      pendingData.lastName ||
      tenantData.lastName ||
      displayNameParts.lastName ||
      emailNameParts.lastName,
    80
  );

  const phone = normalizeText(
    request.data?.phone ||
      pendingData.phone ||
      tenantData.phone ||
      authUser?.phoneNumber,
    40
  );
  const missingProfileFields = [];
  if (!firstName) missingProfileFields.push("firstName");
  if (!lastName) missingProfileFields.push("lastName");
  if (!phone) missingProfileFields.push("phone");

  const now = FieldValue.serverTimestamp();
  const createdAt = pendingData.createdAt || now;

  const pendingPayload = {
    uid,
    email,
    firstName,
    lastName,
    phone,
    role: "tenant",
    status: "pending",
    termsCondition: Boolean(request.data?.termsCondition),
    profileComplete: missingProfileFields.length === 0,
    missingProfileFields,
    createdAt,
    updatedAt: now,
  };

  await Promise.all([
    pendingRef.set(pendingPayload, { merge: true }),
    pendingAliasRef.set(pendingPayload, { merge: true }),
  ]);

  logger.info("Pending application submitted", { uid, email });

  return {
    ok: true,
    pendingId: uid,
    status: "pending",
    profileComplete: missingProfileFields.length === 0,
    missingProfileFields,
  };
});

exports.approvePendingApplication = onCall({ region: REGION }, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "You must be signed in.");
  }

  await assertAdmin(request.auth.uid);

  const pendingId = normalizeText(request.data?.pendingId || request.data?.uid, 160);
  if (!pendingId) {
    throw new HttpsError("invalid-argument", "pendingId is required.");
  }

  const pendingRef = db.collection(COLLECTIONS.PENDING_APPLICATION).doc(pendingId);
  const pendingAliasRef = db.collection(COLLECTIONS.PENDING_APPLICATION_ALIAS).doc(pendingId);
  const counterRef = db.collection(COLLECTIONS.META).doc("managed_tenants_counter");
  const [pendingPrecheckSnap, pendingAliasPrecheckSnap] = await Promise.all([
    pendingRef.get(),
    pendingAliasRef.get(),
  ]);
  const precheckSnap = pendingPrecheckSnap.exists ? pendingPrecheckSnap : pendingAliasPrecheckSnap;
  if (!precheckSnap.exists) {
    throw new HttpsError("not-found", "Pending application not found.");
  }
  const precheckPendingData = precheckSnap.data() || {};
  const resolvedTenantUid = await resolveTenantUid(pendingId, precheckPendingData);

  let resultPayload = {
    pendingId,
    tenantUid: "",
    managedTenantId: "",
  };

  await db.runTransaction(async (tx) => {
    const [pendingPrimarySnap, pendingAliasSnap] = await Promise.all([
      tx.get(pendingRef),
      tx.get(pendingAliasRef),
    ]);
    const pendingSnap = pendingPrimarySnap.exists ? pendingPrimarySnap : pendingAliasSnap;
    if (!pendingSnap.exists) {
      throw new HttpsError("not-found", "Pending application not found.");
    }

    const pending = pendingSnap.data() || {};
    const tenantUid = normalizeText(pending.uid || resolvedTenantUid || pendingId, 160);
    const firstName = normalizeText(pending.firstName, 80);
    const lastName = normalizeText(pending.lastName, 80);
    const email = normalizeEmail(pending.email);
    const phone = normalizeText(pending.phone, 40);

    if (!tenantUid || !email) {
      throw new HttpsError(
        "failed-precondition",
        "Pending application has incomplete data."
      );
    }
    const safeFirstName = firstName || "Tenant";
    const safeLastName = lastName || "";

    const now = FieldValue.serverTimestamp();
    const createdAt = pending.createdAt || now;
    const registrationDate =
      pending.createdAt && typeof pending.createdAt.toDate === "function"
        ? pending.createdAt.toDate().toISOString()
        : new Date().toISOString();

    const counterSnap = await tx.get(counterRef);
    let managedTenantId = Date.now();
    if (counterSnap.exists) {
      const current = Number(counterSnap.data()?.lastManagedTenantId);
      if (Number.isFinite(current) && current > 0) {
        managedTenantId = current + 1;
      }
    }

    tx.set(
      counterRef,
      {
        lastManagedTenantId: managedTenantId,
        updatedAt: now,
      },
      { merge: true }
    );

    const tenantRef = db.collection(COLLECTIONS.TENANTS).doc(tenantUid);
    tx.set(
      tenantRef,
      {
        uid: tenantUid,
        firstName: safeFirstName,
        lastName: safeLastName,
        email,
        phone,
        role: "tenant",
        approvalState: "approved",
        createdAt,
        updatedAt: now,
        approvedAt: now,
        approvedBy: request.auth.uid,
      },
      { merge: true }
    );

    const managedTenantRef = db
      .collection(COLLECTIONS.MANAGED_TENANTS)
      .doc(String(managedTenantId));

    tx.set(
      managedTenantRef,
      {
        id: managedTenantId,
        uid: tenantUid,
        firstName: safeFirstName,
        lastName: safeLastName,
        email,
        phone,
        room: "",
        checkin: "",
        leaseEnd: "",
        duration: "",
        rent: 0,
        status: "Unpaid",
        paymentStatus: "Unpaid",
        registrationDate,
        createdAt,
        updatedAt: now,
        approvalState: "approved",
        approvedAt: now,
        approvedBy: request.auth.uid,
      },
      { merge: true }
    );

    tx.delete(pendingRef);
    tx.delete(pendingAliasRef);

    resultPayload = {
      pendingId,
      tenantUid,
      managedTenantId: String(managedTenantId),
    };
  });

  logger.info("Pending application approved", {
    pendingId: resultPayload.pendingId,
    tenantUid: resultPayload.tenantUid,
    managedTenantId: resultPayload.managedTenantId,
    adminUid: request.auth.uid,
  });

  return {
    ok: true,
    ...resultPayload,
  };
});

exports.rejectPendingApplication = onCall({ region: REGION }, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "You must be signed in.");
  }

  await assertAdmin(request.auth.uid);

  const pendingId = normalizeText(request.data?.pendingId || request.data?.uid, 160);
  if (!pendingId) {
    throw new HttpsError("invalid-argument", "pendingId is required.");
  }

  const pendingRef = db.collection(COLLECTIONS.PENDING_APPLICATION).doc(pendingId);
  const pendingAliasRef = db.collection(COLLECTIONS.PENDING_APPLICATION_ALIAS).doc(pendingId);

  await db.runTransaction(async (tx) => {
    const [pendingPrimarySnap, pendingAliasSnap] = await Promise.all([
      tx.get(pendingRef),
      tx.get(pendingAliasRef),
    ]);
    const pendingSnap = pendingPrimarySnap.exists ? pendingPrimarySnap : pendingAliasSnap;
    if (!pendingSnap.exists) {
      throw new HttpsError("not-found", "Pending application not found.");
    }

    const pending = pendingSnap.data() || {};
    const tenantUid = normalizeText(pending.uid || pendingId, 160);
    const now = FieldValue.serverTimestamp();

    if (tenantUid) {
      const tenantRef = db.collection(COLLECTIONS.TENANTS).doc(tenantUid);
      tx.set(
        tenantRef,
        {
          approvalState: "rejected",
          rejectedAt: now,
          rejectedBy: request.auth.uid,
          updatedAt: now,
        },
        { merge: true }
      );
    }

    tx.delete(pendingRef);
    tx.delete(pendingAliasRef);
  });

  logger.info("Pending application rejected", {
    pendingId,
    adminUid: request.auth.uid,
  });

  return {
    ok: true,
    pendingId,
  };
});
