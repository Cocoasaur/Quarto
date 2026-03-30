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
  PENDING_APPLICATION: "pendingApproval",
  PAYMENTS: "payments",
  MANAGED_PAYMENTS: "managed_payments",
  CHARGES: "charges",
  PAYMENT_AUDIT: "payment_audit",
  SETTINGS: "settings",
  META: "_meta",
};
const PENDING_APPLICATION_COLLECTIONS = [COLLECTIONS.PENDING_APPLICATION];
const PAYMENT_METHODS = new Set(["Cash", "GCash", "Bank", "Other"]);
const CHARGE_TYPES = new Set(["monthly_rent", "utilities", "deposit", "damages", "other"]);
const DEFAULT_TIMEZONE = "Asia/Manila";

function normalizeText(value, maxLength = 160) {
  return String(value || "").trim().slice(0, maxLength);
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function normalizeApprovalState(value) {
  const normalized = normalizeText(value, 40).toLowerCase();
  if (normalized === "pending" || normalized === "approved" || normalized === "rejected") {
    return normalized;
  }
  return "";
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(value));
}

function buildPendingSubmissionResult({
  ok = true,
  pendingId = "",
  tenantUid = "",
  status = "pending",
  skipped = false,
  reason = "",
  profileComplete,
  missingProfileFields,
} = {}) {
  const payload = {
    ok: ok !== false,
    pendingId: normalizeText(pendingId, 160),
    tenantUid: normalizeText(tenantUid, 160),
    status: normalizeApprovalState(status) || "pending",
    skipped: Boolean(skipped),
    reason: normalizeText(reason, 160),
  };

  if (typeof profileComplete === "boolean") {
    payload.profileComplete = profileComplete;
  }

  if (Array.isArray(missingProfileFields)) {
    payload.missingProfileFields = missingProfileFields;
  }

  return payload;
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

async function resolveAuthUidForRejection({ tenantUid, email }) {
  const auth = getAuth();
  const normalizedUid = normalizeText(tenantUid, 160);
  const normalizedEmail = normalizeEmail(email);
  const lookupErrors = [];

  if (normalizedUid) {
    try {
      const byUid = await auth.getUser(normalizedUid);
      if (byUid?.uid) return byUid.uid;
    } catch (error) {
      if (error?.code !== "auth/user-not-found") {
        lookupErrors.push(`uid lookup failed: ${error?.message || String(error)}`);
        logger.warn("Could not resolve auth user by uid during rejection", {
          tenantUid: normalizedUid,
          error: error?.message || String(error),
        });
      }
    }
  }

  if (normalizedEmail) {
    try {
      const byEmail = await auth.getUserByEmail(normalizedEmail);
      if (byEmail?.uid) return byEmail.uid;
    } catch (error) {
      if (error?.code !== "auth/user-not-found") {
        lookupErrors.push(`email lookup failed: ${error?.message || String(error)}`);
        logger.warn("Could not resolve auth user by email during rejection", {
          email: normalizedEmail,
          error: error?.message || String(error),
        });
      }
    }
  }

  if (lookupErrors.length) {
    throw new HttpsError(
      "internal",
      `Could not verify auth account before rejection: ${lookupErrors.join(" | ")}`
    );
  }

  return "";
}

exports.requestTenantPasswordResetEligibility = onCall({ region: REGION }, async (request) => {
  const email = normalizeEmail(request.data?.email);

  if (!isValidEmail(email)) {
    throw new HttpsError("invalid-argument", "A valid email is required.");
  }

  try {
    const userRecord = await getAuth().getUserByEmail(email);
    const uid = normalizeText(userRecord?.uid, 160);

    if (!uid) {
      return { eligible: false };
    }

    const [tenantSnap, pendingSnap] = await Promise.all([
      db.collection(COLLECTIONS.TENANTS).doc(uid).get(),
      db.collection(COLLECTIONS.PENDING_APPLICATION).doc(uid).get(),
    ]);

    return {
      eligible: tenantSnap.exists || pendingSnap.exists,
    };
  } catch (error) {
    if (error?.code === "auth/user-not-found") {
      return { eligible: false };
    }

    logger.error("Failed to verify tenant password reset eligibility", {
      email,
      error: error?.message || String(error),
    });

    throw new HttpsError("internal", "Unable to verify tenant eligibility right now.");
  }
});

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
  const tenantRef = db.collection(COLLECTIONS.TENANTS).doc(uid);

  const [pendingSnap, tenantSnap] = await Promise.all([
    pendingRef.get(),
    tenantRef.get(),
  ]);

  const existingPendingSnap = pendingSnap;
  const pendingData = existingPendingSnap.exists ? existingPendingSnap.data() || {} : {};
  const tenantData = tenantSnap.exists ? tenantSnap.data() || {} : {};
  const tenantApprovalState = normalizeApprovalState(tenantData.approvalState);

  if (tenantApprovalState === "approved" || tenantApprovalState === "rejected") {
    logger.info("Pending application submission skipped due to terminal tenant state", {
      uid,
      email,
      status: tenantApprovalState,
    });

    return buildPendingSubmissionResult({
      pendingId: existingPendingSnap.exists ? uid : "",
      tenantUid: uid,
      status: tenantApprovalState,
      skipped: true,
      reason: `tenant-already-${tenantApprovalState}`,
    });
  }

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

  await pendingRef.set(pendingPayload, { merge: true });

  logger.info("Pending application submitted", { uid, email });

  return buildPendingSubmissionResult({
    pendingId: uid,
    tenantUid: uid,
    status: "pending",
    skipped: false,
    reason: existingPendingSnap.exists ? "pending-application-updated" : "pending-application-created",
    profileComplete: missingProfileFields.length === 0,
    missingProfileFields,
  });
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
  const counterRef = db.collection(COLLECTIONS.META).doc("managed_tenants_counter");
  const precheckSnap = await pendingRef.get();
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
    const pendingSnap = await tx.get(pendingRef);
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
        status: "No Status",
        paymentStatus: "No Status",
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

    if (tenantUid && tenantUid !== pendingId) {
      tx.delete(db.collection(COLLECTIONS.PENDING_APPLICATION).doc(tenantUid));
    }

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
  try {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "You must be signed in.");
    }

    await assertAdmin(request.auth.uid);

    const pendingId = normalizeText(request.data?.pendingId || request.data?.uid, 160);
    const providedUid = normalizeText(request.data?.uid, 160);
    const providedEmail = normalizeEmail(request.data?.email);
    const requireAuthDeletion = request.data?.requireAuthDeletion !== false;

    if (!pendingId && !providedUid && !providedEmail) {
      throw new HttpsError(
        "invalid-argument",
        "At least one of pendingId, uid, or email is required."
      );
    }

    async function findPendingById(id) {
      if (!id) return null;

      for (const collectionName of PENDING_APPLICATION_COLLECTIONS) {
        const snap = await db.collection(collectionName).doc(id).get();
        if (snap.exists) {
          return snap;
        }
      }

      return null;
    }

    async function findPendingByEmail(email) {
      if (!email) return null;

      for (const collectionName of PENDING_APPLICATION_COLLECTIONS) {
        const querySnap = await db
          .collection(collectionName)
          .where("email", "==", email)
          .limit(1)
          .get();

        if (!querySnap.empty) {
          return querySnap.docs[0];
        }
      }

      return null;
    }

    const idCandidates = [...new Set([pendingId, providedUid].filter(Boolean))];
    let pendingSnap = null;

    for (const id of idCandidates) {
      pendingSnap = await findPendingById(id);
      if (pendingSnap) break;
    }

    if (!pendingSnap && providedEmail) {
      pendingSnap = await findPendingByEmail(providedEmail);
    }

    const pendingExists = Boolean(pendingSnap?.exists);
    if (!pendingExists && !providedUid && !providedEmail) {
      throw new HttpsError("not-found", "Pending application not found.");
    }

    const pendingData = pendingExists ? pendingSnap.data() || {} : {};
    const tenantUid = normalizeText(pendingData.uid || providedUid || pendingId, 160);
    const pendingEmail = normalizeEmail(pendingData.email || providedEmail);

    if (requireAuthDeletion && !pendingEmail && !tenantUid) {
      throw new HttpsError(
        "failed-precondition",
        "Pending application uid/email is required to delete authentication."
      );
    }

    let authDeleted = true;
    let authDeleteError = "";
    let authUidDeleted = "";

    if (requireAuthDeletion) {
      try {
        const authUidToDelete = await resolveAuthUidForRejection({
          tenantUid,
          email: pendingEmail,
        });
        authUidDeleted = normalizeText(authUidToDelete, 160);
        if (authUidDeleted) {
          await getAuth().deleteUser(authUidDeleted);
        }
        authDeleted = true;
      } catch (error) {
        if (error?.code === "auth/user-not-found") {
          authDeleted = true;
        } else {
          authDeleted = false;
          authDeleteError = error?.message || String(error);
          throw new HttpsError(
            "failed-precondition",
            `Authentication deletion failed: ${authDeleteError}`
          );
        }
      }
    }

    if (tenantUid) {
      const now = FieldValue.serverTimestamp();
      await db.collection(COLLECTIONS.TENANTS).doc(tenantUid).set(
        {
          approvalState: "rejected",
          rejectedAt: now,
          rejectedBy: request.auth.uid,
          updatedAt: now,
        },
        { merge: true }
      );
    }

    const deleteIds = [...new Set([pendingId, providedUid, tenantUid, pendingSnap?.id].filter(Boolean))];
    const deletePromises = [];

    for (const collectionName of PENDING_APPLICATION_COLLECTIONS) {
      for (const id of deleteIds) {
        deletePromises.push(
          db.collection(collectionName).doc(id).delete().catch((error) => {
            logger.warn("Could not delete pending doc by id", {
              collectionName,
              id,
              error: error?.message || String(error),
            });
          })
        );
      }
    }

    // Extra cleanup for legacy docs with different IDs but same email.
    if (pendingEmail) {
      for (const collectionName of PENDING_APPLICATION_COLLECTIONS) {
        const querySnap = await db.collection(collectionName).where("email", "==", pendingEmail).get();
        querySnap.docs.forEach((doc) => {
          deletePromises.push(
            doc.ref.delete().catch((error) => {
              logger.warn("Could not delete pending doc by email", {
                collectionName,
                docId: doc.id,
                email: pendingEmail,
                error: error?.message || String(error),
              });
            })
          );
        });
      }
    }

    await Promise.all(deletePromises);

    logger.info("Pending application rejected", {
      pendingId: pendingId || pendingSnap?.id || "",
      authUidDeleted,
      authDeleted,
      adminUid: request.auth.uid,
    });

    return {
      ok: true,
      pendingId: pendingId || pendingSnap?.id || "",
      authDeleted,
      authDeleteError,
      authUidDeleted,
    };
  } catch (error) {
    if (error instanceof HttpsError) {
      throw error;
    }

    const detail = error?.message || String(error);
    logger.error("rejectPendingApplication internal failure", {
      error: detail,
      adminUid: request?.auth?.uid || "",
      pendingId: normalizeText(request?.data?.pendingId || request?.data?.uid, 160),
    });
    throw new HttpsError("internal", `Failed to reject pending application: ${detail}`);
  }
});

exports.deleteTenantCascade = onCall({ region: REGION }, async (request) => {
  try {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "You must be signed in.");
    }

    await assertAdmin(request.auth.uid);

    const providedTenantId = normalizeText(request.data?.tenantId, 160);
    const providedUid = normalizeText(request.data?.uid, 160);
    const providedEmail = normalizeEmail(request.data?.email);
    const managedTenantDocId = normalizeText(request.data?.managedTenantDocId, 160);
    const requireAuthDeletion = request.data?.requireAuthDeletion !== false;

    if (!providedTenantId && !providedUid && !providedEmail && !managedTenantDocId) {
      throw new HttpsError(
        "invalid-argument",
        "At least one identifier is required (tenantId, uid, email, managedTenantDocId)."
      );
    }

    const toUniqueNonEmpty = (values) => [...new Set(values.map((value) => String(value || "").trim()).filter(Boolean))];
    const normalizeNumeric = (value) => {
      const num = Number(String(value || "").trim());
      return Number.isFinite(num) ? num : null;
    };
    const addRef = (refMap, docRef) => {
      if (!docRef?.path) return;
      refMap.set(docRef.path, docRef);
    };
    const isActiveAssignmentStatus = (value) => {
      const status = String(value || "").trim().toLowerCase();
      return status !== "past" && status !== "inactive" && status !== "deleted";
    };

    const managedDocs = new Map();
    const addManagedDoc = (docSnap) => {
      if (!docSnap?.exists) return;
      managedDocs.set(docSnap.ref.path, docSnap);
    };

    const managedCollection = db.collection(COLLECTIONS.MANAGED_TENANTS);

    // Resolve managed tenant docs by direct doc ids.
    for (const docId of toUniqueNonEmpty([managedTenantDocId, providedTenantId, providedUid])) {
      try {
        const snap = await managedCollection.doc(docId).get();
        addManagedDoc(snap);
      } catch (error) {
        logger.warn("Could not fetch managed_tenants doc by id", {
          docId,
          error: error?.message || String(error),
        });
      }
    }

    // Resolve managed tenant docs by uid / email / id field.
    const managedQueryTasks = [];
    const pushManagedQuery = (field, value) => {
      if (value === null || value === undefined || value === "") return;
      managedQueryTasks.push(
        managedCollection
          .where(field, "==", value)
          .get()
          .then((snapshot) => {
            snapshot.docs.forEach((doc) => addManagedDoc(doc));
          })
          .catch((error) => {
            logger.warn("Could not query managed_tenants", {
              field,
              value: String(value),
              error: error?.message || String(error),
            });
          })
      );
    };

    pushManagedQuery("uid", providedUid);
    pushManagedQuery("email", providedEmail);
    pushManagedQuery("id", providedTenantId);
    const providedTenantIdNum = normalizeNumeric(providedTenantId);
    if (providedTenantIdNum !== null) {
      pushManagedQuery("id", providedTenantIdNum);
    }
    await Promise.all(managedQueryTasks);

    let resolvedUid = providedUid;
    let resolvedEmail = providedEmail;
    let resolvedTenantId = providedTenantId;
    let assignedRoom = "";

    if (managedDocs.size > 0) {
      const firstManaged = [...managedDocs.values()][0];
      const managedData = firstManaged.data() || {};
      resolvedUid = normalizeText(managedData.uid || resolvedUid, 160);
      resolvedEmail = normalizeEmail(managedData.email || resolvedEmail);
      resolvedTenantId = normalizeText(managedData.id || resolvedTenantId, 160);
      assignedRoom = normalizeText(managedData.room, 80);
    }

    // Resolve from tenant profile if still missing.
    if (resolvedUid) {
      try {
        const tenantSnap = await db.collection(COLLECTIONS.TENANTS).doc(resolvedUid).get();
        if (tenantSnap.exists) {
          const tenantData = tenantSnap.data() || {};
          resolvedEmail = normalizeEmail(tenantData.email || resolvedEmail);
          if (!assignedRoom) assignedRoom = normalizeText(tenantData.room, 80);
        }
      } catch (error) {
        logger.warn("Could not fetch tenant doc for cascade delete", {
          uid: resolvedUid,
          error: error?.message || String(error),
        });
      }
    }

    if (!resolvedUid && resolvedEmail) {
      try {
        const tenantByEmailSnap = await db
          .collection(COLLECTIONS.TENANTS)
          .where("email", "==", resolvedEmail)
          .limit(1)
          .get();
        if (!tenantByEmailSnap.empty) {
          const doc = tenantByEmailSnap.docs[0];
          resolvedUid = normalizeText(doc.id || doc.data()?.uid, 160);
          const tenantData = doc.data() || {};
          if (!assignedRoom) assignedRoom = normalizeText(tenantData.room, 80);
        }
      } catch (error) {
        logger.warn("Could not query tenant by email for cascade delete", {
          email: resolvedEmail,
          error: error?.message || String(error),
        });
      }
    }

    // Delete Authentication first when requested.
    let authDeleted = true;
    let authDeleteError = "";
    let authUidDeleted = "";

    if (requireAuthDeletion) {
      try {
        if (resolvedEmail) {
          const userByEmail = await getAuth().getUserByEmail(resolvedEmail);
          authUidDeleted = normalizeText(userByEmail?.uid, 160);
          if (authUidDeleted) {
            await getAuth().deleteUser(authUidDeleted);
          }
        } else if (resolvedUid) {
          const userByUid = await getAuth().getUser(resolvedUid);
          authUidDeleted = normalizeText(userByUid?.uid, 160);
          if (authUidDeleted) {
            await getAuth().deleteUser(authUidDeleted);
          }
        } else {
          throw new HttpsError(
            "failed-precondition",
            "Cannot resolve auth account for deletion (missing uid/email)."
          );
        }
      } catch (error) {
        if (error instanceof HttpsError) {
          throw error;
        }

        if (error?.code === "auth/user-not-found") {
          authDeleted = true;
        } else {
          authDeleted = false;
          authDeleteError = error?.message || String(error);
          throw new HttpsError(
            "failed-precondition",
            `Authentication deletion failed: ${authDeleteError}`
          );
        }
      }
    }

    const refsToDelete = new Map();

    // Tenants doc(s)
    for (const uidCandidate of toUniqueNonEmpty([resolvedUid, providedUid])) {
      addRef(refsToDelete, db.collection(COLLECTIONS.TENANTS).doc(uidCandidate));
    }

    // managed_tenants docs
    managedDocs.forEach((docSnap) => addRef(refsToDelete, docSnap.ref));

    const managedIdCandidates = toUniqueNonEmpty([managedTenantDocId, providedTenantId, resolvedTenantId, resolvedUid]);
    for (const managedDocIdCandidate of managedIdCandidates) {
      addRef(refsToDelete, managedCollection.doc(managedDocIdCandidate));
    }

    const addQueryRefs = async (collectionName, field, values) => {
      const candidates = [...new Set(values.filter((value) => value !== null && value !== undefined && value !== ""))];
      for (const value of candidates) {
        try {
          const snap = await db.collection(collectionName).where(field, "==", value).get();
          snap.docs.forEach((doc) => addRef(refsToDelete, doc.ref));
        } catch (error) {
          logger.warn("Cascade delete query failed", {
            collectionName,
            field,
            value: String(value),
            error: error?.message || String(error),
          });
        }
      }
    };

    // managed_tenants fallback queries
    await addQueryRefs(COLLECTIONS.MANAGED_TENANTS, "uid", toUniqueNonEmpty([resolvedUid, providedUid]));
    await addQueryRefs(COLLECTIONS.MANAGED_TENANTS, "email", toUniqueNonEmpty([resolvedEmail, providedEmail]));
    await addQueryRefs(COLLECTIONS.MANAGED_TENANTS, "id", toUniqueNonEmpty([resolvedTenantId, providedTenantId]));
    const idNumericCandidates = [normalizeNumeric(resolvedTenantId), normalizeNumeric(providedTenantId)].filter((n) => n !== null);
    await addQueryRefs(COLLECTIONS.MANAGED_TENANTS, "id", idNumericCandidates);

    // Pending application docs by id and email.
    for (const collectionName of PENDING_APPLICATION_COLLECTIONS) {
      for (const idCandidate of toUniqueNonEmpty([resolvedUid, providedUid, providedTenantId, resolvedTenantId])) {
        addRef(refsToDelete, db.collection(collectionName).doc(idCandidate));
      }
      await addQueryRefs(collectionName, "email", toUniqueNonEmpty([resolvedEmail, providedEmail]));
      await addQueryRefs(collectionName, "uid", toUniqueNonEmpty([resolvedUid, providedUid]));
    }

    // Payment docs (new and legacy).
    const paymentCollections = [COLLECTIONS.PAYMENTS, COLLECTIONS.MANAGED_PAYMENTS];
    const tenantIdStringCandidates = toUniqueNonEmpty([providedTenantId, resolvedTenantId]);
    const tenantIdNumberCandidates = [normalizeNumeric(providedTenantId), normalizeNumeric(resolvedTenantId)].filter((n) => n !== null);
    for (const paymentCollection of paymentCollections) {
      await addQueryRefs(paymentCollection, "tenantEmail", toUniqueNonEmpty([resolvedEmail, providedEmail]));
      await addQueryRefs(paymentCollection, "tenantId", tenantIdStringCandidates);
      await addQueryRefs(paymentCollection, "tenantId", tenantIdNumberCandidates);
      await addQueryRefs(paymentCollection, "tenantUid", toUniqueNonEmpty([resolvedUid, providedUid]));
    }

    await addQueryRefs(COLLECTIONS.CHARGES, "tenantUid", toUniqueNonEmpty([resolvedUid, providedUid]));
    await addQueryRefs(COLLECTIONS.CHARGES, "tenantEmail", toUniqueNonEmpty([resolvedEmail, providedEmail]));
    await addQueryRefs(COLLECTIONS.CHARGES, "tenantId", tenantIdStringCandidates);
    await addQueryRefs(COLLECTIONS.CHARGES, "tenantId", tenantIdNumberCandidates);
    await addQueryRefs(COLLECTIONS.PAYMENT_AUDIT, "tenantUid", toUniqueNonEmpty([resolvedUid, providedUid]));

    // Ticket and promissory request docs.
    await addQueryRefs("supportTickets", "tenantID", toUniqueNonEmpty([resolvedUid, providedUid]));
    await addQueryRefs("supportTickets", "emailAddress", toUniqueNonEmpty([resolvedEmail, providedEmail]));
    await addQueryRefs("promissory_request", "tenantID", toUniqueNonEmpty([resolvedUid, providedUid]));
    await addQueryRefs("promissory_request", "emailAddress", toUniqueNonEmpty([resolvedEmail, providedEmail]));

    const allRefs = [...refsToDelete.values()];
    const chunkSize = 400;
    let deletedDocs = 0;

    for (let start = 0; start < allRefs.length; start += chunkSize) {
      const chunk = allRefs.slice(start, start + chunkSize);
      const batch = db.batch();
      chunk.forEach((ref) => batch.delete(ref));
      await batch.commit();
      deletedDocs += chunk.length;
    }

    // Release room only when no remaining active managed tenant is assigned to that room.
    if (assignedRoom) {
      try {
        const remainingAssignmentsSnap = await db
          .collection(COLLECTIONS.MANAGED_TENANTS)
          .where("room", "==", assignedRoom)
          .get();

        const hasActiveOccupant = remainingAssignmentsSnap.docs.some((doc) => {
          const data = doc.data() || {};
          return isActiveAssignmentStatus(data.status || data.paymentStatus);
        });

        if (!hasActiveOccupant) {
          const roomUpdates = [];
          const assignedRoomNum = normalizeNumeric(assignedRoom);
          const roomQueries = [];
          roomQueries.push(db.collection("rooms").where("roomNumber", "==", assignedRoom).get());
          if (assignedRoomNum !== null) {
            roomQueries.push(db.collection("rooms").where("roomNumber", "==", assignedRoomNum).get());
          }

          const roomSnaps = await Promise.all(roomQueries);
          roomSnaps.forEach((snap) => {
            snap.docs.forEach((doc) => {
              roomUpdates.push(
                doc.ref.set(
                  {
                    availability: "Vacant",
                    status: "Vacant",
                    tenantName: "",
                    occupantName: "",
                    updatedAt: FieldValue.serverTimestamp(),
                  },
                  { merge: true }
                )
              );
            });
          });

          if (roomUpdates.length > 0) {
            await Promise.all(roomUpdates);
          }
        }
      } catch (error) {
        logger.warn("Room availability cleanup failed after tenant delete", {
          room: assignedRoom,
          error: error?.message || String(error),
        });
      }
    }

    logger.info("Tenant cascade delete completed", {
      adminUid: request.auth.uid,
      tenantId: providedTenantId || resolvedTenantId,
      tenantUid: resolvedUid,
      tenantEmail: resolvedEmail,
      deletedDocs,
      authDeleted,
      authUidDeleted,
    });

    return {
      ok: true,
      deletedDocs,
      tenantId: providedTenantId || resolvedTenantId || "",
      tenantUid: resolvedUid || "",
      tenantEmail: resolvedEmail || "",
      authDeleted,
      authDeleteError,
      authUidDeleted,
    };
  } catch (error) {
    if (error instanceof HttpsError) {
      throw error;
    }

    const detail = error?.message || String(error);
    logger.error("deleteTenantCascade internal failure", {
      error: detail,
      adminUid: request?.auth?.uid || "",
      tenantId: normalizeText(request?.data?.tenantId, 160),
      uid: normalizeText(request?.data?.uid, 160),
      email: normalizeEmail(request?.data?.email),
    });
    throw new HttpsError("internal", `Failed to delete tenant records: ${detail}`);
  }
});

function normalizeNumber(value, fallback = 0) {
  const parsed = Number(String(value ?? "").replace(/,/g, "").trim());
  return Number.isFinite(parsed) ? parsed : fallback;
}

function getCurrentYmdInTimezone(timeZone = DEFAULT_TIMEZONE) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(new Date());
  const year = parts.find((item) => item.type === "year")?.value || "1970";
  const month = parts.find((item) => item.type === "month")?.value || "01";
  const day = parts.find((item) => item.type === "day")?.value || "01";
  return `${year}-${month}-${day}`;
}

function normalizeYmd(value) {
  if (value && typeof value === "object") {
    if (typeof value.toDate === "function") {
      const fromTimestamp = value.toDate();
      if (!Number.isNaN(fromTimestamp.getTime())) {
        return fromTimestamp.toISOString().split("T")[0];
      }
    }

    if (typeof value.seconds === "number") {
      const fromSeconds = new Date(value.seconds * 1000);
      if (!Number.isNaN(fromSeconds.getTime())) {
        return fromSeconds.toISOString().split("T")[0];
      }
    }
  }

  const raw = String(value || "").trim();
  if (!raw) return "";

  const ymdMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymdMatch) {
    return `${ymdMatch[1]}-${ymdMatch[2]}-${ymdMatch[3]}`;
  }

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toISOString().split("T")[0];
}

function normalizeBillingPeriod(value, fallbackYmd = "") {
  const raw = String(value || "").trim();
  const direct = raw.match(/^(\d{4})-(\d{2})$/);
  if (direct) return `${direct[1]}-${direct[2]}`;

  const ymd = normalizeYmd(raw || fallbackYmd || getCurrentYmdInTimezone());
  if (!ymd) return "";
  return ymd.slice(0, 7);
}

function toSafeDocPart(value) {
  return String(value || "")
    .trim()
    .replace(/[^\w-]/g, "_")
    .slice(0, 120);
}

function buildChargeId(tenantUid, chargeType, billingPeriod) {
  return `${toSafeDocPart(tenantUid)}_${toSafeDocPart(chargeType)}_${toSafeDocPart(billingPeriod)}`;
}

function normalizeChargeType(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (CHARGE_TYPES.has(raw)) return raw;
  return "other";
}

function normalizePaymentMethod(value) {
  const raw = String(value || "").trim();
  if (PAYMENT_METHODS.has(raw)) return raw;

  const normalized = raw.toLowerCase();
  if (normalized === "cash") return "Cash";
  if (normalized === "gcash") return "GCash";
  if (normalized === "bank") return "Bank";
  return "Other";
}

function compareYmd(a, b) {
  const left = normalizeYmd(a);
  const right = normalizeYmd(b);
  if (!left && !right) return 0;
  if (!left) return 1;
  if (!right) return -1;
  return left.localeCompare(right);
}

function isVoidStatus(status) {
  return String(status || "").trim().toLowerCase() === "voided";
}

function deriveChargeStatus({ status, balance, amountDue, amountPaid, dueDate, todayYmd }) {
  if (isVoidStatus(status)) return "Voided";

  const safeDue = normalizeYmd(dueDate);
  const safeToday = normalizeYmd(todayYmd) || getCurrentYmdInTimezone();
  const safeAmountDue = Math.max(0, normalizeNumber(amountDue, 0));
  const safeAmountPaid = Math.max(0, normalizeNumber(amountPaid, 0));
  const safeBalance = Math.max(0, normalizeNumber(balance, safeAmountDue - safeAmountPaid));

  if (safeBalance <= 0) return "Paid";
  if (safeDue && safeDue < safeToday) return "Overdue";
  if (safeAmountPaid > 0 && safeAmountPaid < safeAmountDue) return "Partially Paid";
  return "Pending";
}

function roundMoney(value) {
  return Number(Math.max(0, normalizeNumber(value, 0)).toFixed(2));
}

function isDepositCharge(charge) {
  return normalizeChargeType(charge?.chargeType) === "deposit";
}

function isDownpaymentExempt(tenant) {
  const value = tenant?.downpaymentExempt;
  if (typeof value === "boolean") return value;
  const lowered = String(value || "").trim().toLowerCase();
  return lowered === "true" || lowered === "1" || lowered === "yes";
}

function deriveTenantBillingSnapshot(tenant, charges, todayYmd = "") {
  const list = Array.isArray(charges) ? charges : [];
  const safeToday = normalizeYmd(todayYmd) || getCurrentYmdInTimezone();
  const downpaymentRequired = !isDownpaymentExempt(tenant);

  const activeCharges = list
    .filter((charge) => !isVoidStatus(charge?.status))
    .map((charge) => {
      const amountDue = roundMoney(charge?.amountDue);
      const amountPaid = roundMoney(charge?.amountPaid);
      const balance = roundMoney(charge?.balance ?? (amountDue - amountPaid));
      const dueDate = normalizeYmd(charge?.dueDate);
      const runtimeStatus = deriveChargeStatus({
        status: charge?.status,
        amountDue,
        amountPaid,
        balance,
        dueDate,
        todayYmd: safeToday,
      });
      return { ...charge, amountDue, amountPaid, balance, dueDate, runtimeStatus };
    });

  const openCharges = activeCharges.filter((charge) => charge.balance > 0);
  const nearestOpenDueDate = [...openCharges]
    .filter((charge) => charge.dueDate)
    .sort((a, b) => {
      const byDate = compareYmd(a.dueDate, b.dueDate);
      if (byDate !== 0) return byDate;
      return String(a.id || "").localeCompare(String(b.id || ""));
    })[0]?.dueDate || "";

  const depositCharges = activeCharges.filter((charge) => isDepositCharge(charge));
  const openDepositCharges = depositCharges.filter((charge) => charge.balance > 0);

  let downpaymentState = "Paid";
  if (!downpaymentRequired) {
    downpaymentState = "Exempt";
  } else if (depositCharges.length === 0) {
    downpaymentState = "Missing";
  } else if (openDepositCharges.length === 0) {
    downpaymentState = "Paid";
  } else if (openDepositCharges.some((charge) => charge.runtimeStatus === "Overdue")) {
    downpaymentState = "Overdue";
  } else if (
    openDepositCharges.some(
      (charge) => charge.runtimeStatus === "Partially Paid" || charge.amountPaid > 0
    )
  ) {
    downpaymentState = "Partially Paid";
  } else {
    downpaymentState = "Pending";
  }

  let paymentStatus = "Paid";
  if (openCharges.some((charge) => charge.runtimeStatus === "Overdue")) {
    paymentStatus = "Overdue";
  } else if (openCharges.some((charge) => charge.runtimeStatus === "Partially Paid")) {
    paymentStatus = "Partially Paid";
  } else if (openCharges.length > 0) {
    paymentStatus = "Pending";
  } else if (downpaymentRequired && downpaymentState !== "Paid") {
    if (downpaymentState === "Overdue") paymentStatus = "Overdue";
    else if (downpaymentState === "Partially Paid") paymentStatus = "Partially Paid";
    else paymentStatus = "Pending";
  }

  return {
    paymentStatus,
    status: paymentStatus,
    downpaymentState,
    downpaymentRequired,
    nextDueDate: nearestOpenDueDate,
    nearestOpenDueDate,
    openCount: openCharges.length,
    totalBalance: roundMoney(openCharges.reduce((sum, charge) => sum + charge.balance, 0)),
  };
}

function deriveTenantPaymentStatusFromCharges(charges, todayYmd = "", tenant = null) {
  const snapshot = deriveTenantBillingSnapshot(tenant || {}, charges || [], todayYmd);
  return snapshot.paymentStatus || "Pending";
}

function composeTenantDisplayName(tenant = {}) {
  const fromParts = [tenant?.firstName, tenant?.lastName]
    .map((part) => String(part || "").trim())
    .filter(Boolean)
    .join(" ");
  if (fromParts) return fromParts;
  return normalizeText(tenant?.fullName, 160);
}

function computeDueDateFromPeriod(billingPeriod, dueDay) {
  const [yearStr, monthStr] = String(billingPeriod || "").split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    return "";
  }

  const safeDay = Math.min(Math.max(1, Number(dueDay) || 1), 31);
  const monthEnd = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = String(Math.min(monthEnd, safeDay)).padStart(2, "0");
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${day}`;
}

async function getPaymentDueDaySetting() {
  try {
    const snap = await db.collection(COLLECTIONS.SETTINGS).doc("payment").get();
    if (!snap.exists) return 1;
    const data = snap.data() || {};
    const dueDay = normalizeNumber(data.dueDate ?? data.dueDay, 1);
    if (dueDay < 1 || dueDay > 31) return 1;
    return Math.floor(dueDay);
  } catch (error) {
    logger.warn("Could not read payment due-day setting. Falling back to day 1.", {
      error: error?.message || String(error),
    });
    return 1;
  }
}

async function resolveManagedTenantByUid(tenantUid) {
  const uid = normalizeText(tenantUid, 160);
  if (!uid) return null;

  const byUidSnap = await db
    .collection(COLLECTIONS.MANAGED_TENANTS)
    .where("uid", "==", uid)
    .limit(1)
    .get();

  if (!byUidSnap.empty) {
    const doc = byUidSnap.docs[0];
    return { _docId: doc.id, ...(doc.data() || {}) };
  }

  const directSnap = await db.collection(COLLECTIONS.MANAGED_TENANTS).doc(uid).get();
  if (directSnap.exists) {
    return { _docId: directSnap.id, ...(directSnap.data() || {}) };
  }

  return null;
}

function buildManagedTenantStatusPayload(tenantUid, billingSnapshot, actorUid, extra = {}) {
  const uid = normalizeText(tenantUid, 160);
  const status = normalizeText(billingSnapshot?.paymentStatus || billingSnapshot?.status, 40) || "Pending";
  return {
    uid,
    status,
    paymentStatus: status,
    downpaymentState: normalizeText(billingSnapshot?.downpaymentState, 40),
    nextDueDate: normalizeYmd(
      billingSnapshot?.nextDueDate || billingSnapshot?.nearestOpenDueDate || ""
    ),
    updatedAt: FieldValue.serverTimestamp(),
    updatedBy: normalizeText(actorUid, 160),
    ...extra,
  };
}

async function setManagedTenantStatusByUid(tenantUid, billingSnapshot, actorUid, extraFields = {}) {
  const uid = normalizeText(tenantUid, 160);
  if (!uid) return;
  const payload = buildManagedTenantStatusPayload(uid, billingSnapshot, actorUid, extraFields);

  const snap = await db
    .collection(COLLECTIONS.MANAGED_TENANTS)
    .where("uid", "==", uid)
    .limit(5)
    .get();

  if (snap.empty) {
    await db.collection(COLLECTIONS.MANAGED_TENANTS).doc(uid).set(payload, { merge: true });
    return;
  }

  await Promise.all(snap.docs.map((doc) => doc.ref.set(payload, { merge: true })));
}

async function setManagedTenantStatusInTransaction(
  tx,
  tenantUid,
  billingSnapshot,
  actorUid,
  extraFields = {}
) {
  const uid = normalizeText(tenantUid, 160);
  if (!uid) return;

  const payload = buildManagedTenantStatusPayload(uid, billingSnapshot, actorUid, extraFields);

  const query = db.collection(COLLECTIONS.MANAGED_TENANTS).where("uid", "==", uid).limit(5);
  const snap = await tx.get(query);

  if (snap.empty) {
    tx.set(db.collection(COLLECTIONS.MANAGED_TENANTS).doc(uid), payload, { merge: true });
    return;
  }

  snap.docs.forEach((doc) => {
    tx.set(doc.ref, payload, { merge: true });
  });
}

async function recomputeTenantPaymentStatusByUid(tenantUid, actorUid, todayYmd = "") {
  const uid = normalizeText(tenantUid, 160);
  if (!uid) return "Pending";

  const safeToday = normalizeYmd(todayYmd) || getCurrentYmdInTimezone();
  const [chargeSnap, tenantProfile] = await Promise.all([
    db.collection(COLLECTIONS.CHARGES).where("tenantUid", "==", uid).get(),
    resolveManagedTenantByUid(uid),
  ]);
  const charges = chargeSnap.docs.map((doc) => ({ id: doc.id, ...(doc.data() || {}) }));
  const billingSnapshot = deriveTenantBillingSnapshot(tenantProfile || {}, charges, safeToday);
  await setManagedTenantStatusByUid(uid, billingSnapshot, actorUid, {
    downpaymentExempt: Boolean(isDownpaymentExempt(tenantProfile)),
  });
  return billingSnapshot.paymentStatus || "Pending";
}

function normalizeLegacyChargeType(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (raw.includes("monthly")) return "monthly_rent";
  if (raw.includes("util")) return "utilities";
  if (raw.includes("deposit") || raw.includes("downpayment")) return "deposit";
  if (raw.includes("damage")) return "damages";
  return "other";
}

function isV2PaymentEventRecord(payment) {
  if (!payment || typeof payment !== "object") return false;
  const status = String(payment.status || "").trim().toLowerCase();
  return status === "posted" || status === "voided" || Array.isArray(payment.allocations) || payment.totalAmount != null;
}

function isLegacyPaymentRecord(payment) {
  if (!payment || typeof payment !== "object") return false;
  if (isV2PaymentEventRecord(payment)) return false;
  return payment.amount != null || payment.status != null || payment.dueDate != null || payment.paidOn != null;
}

exports.generateMonthlyChargesV2 = onCall({ region: REGION }, async (request) => {
  try {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "You must be signed in.");
    }
    await assertAdmin(request.auth.uid);

    const todayYmd = getCurrentYmdInTimezone();
    const billingPeriod = normalizeBillingPeriod(request.data?.billingPeriod, todayYmd);
    if (!billingPeriod) {
      throw new HttpsError("invalid-argument", "billingPeriod must be in YYYY-MM format.");
    }

    const dueDay = await getPaymentDueDaySetting();
    const dueDate = computeDueDateFromPeriod(billingPeriod, dueDay);
    if (!dueDate) {
      throw new HttpsError("failed-precondition", "Could not compute due date for the billing period.");
    }

    const [tenantsSnap, chargesSnap] = await Promise.all([
      db.collection(COLLECTIONS.MANAGED_TENANTS).get(),
      db.collection(COLLECTIONS.CHARGES).get(),
    ]);

    const candidates = tenantsSnap.docs.map((doc) => ({ _docId: doc.id, ...(doc.data() || {}) }));
    const activeTenants = candidates.filter((tenant) => {
      const uid = normalizeText(tenant.uid, 160);
      if (!uid) return false;
      const status = String(tenant.status || tenant.paymentStatus || "").trim().toLowerCase();
      return status !== "past" && status !== "inactive" && status !== "deleted" && status !== "rejected";
    });

    const chargesByTenantUid = new Map();
    const existingChargeIds = new Set();
    chargesSnap.docs.forEach((doc) => {
      const row = { id: doc.id, ...(doc.data() || {}) };
      const rowTenantUid = normalizeText(row.tenantUid, 160);
      if (!rowTenantUid) return;
      if (!chargesByTenantUid.has(rowTenantUid)) {
        chargesByTenantUid.set(rowTenantUid, []);
      }
      chargesByTenantUid.get(rowTenantUid).push(row);
      existingChargeIds.add(String(row.id || doc.id));
    });

    let created = 0;
    let skipped = 0;
    let audited = 0;
    const warnings = [];

    for (const tenant of activeTenants) {
      const tenantUid = normalizeText(tenant.uid, 160);
      try {
        const amountDue = roundMoney(tenant.rent);
        if (!tenantUid || amountDue <= 0) {
          skipped += 1;
          continue;
        }

        const tenantCharges = chargesByTenantUid.get(tenantUid) || [];
        const billingSnapshot = deriveTenantBillingSnapshot(tenant, tenantCharges, todayYmd);
        const gateOpen =
          isDownpaymentExempt(tenant) ||
          billingSnapshot.downpaymentState === "Paid" ||
          billingSnapshot.downpaymentState === "Exempt";
        if (!gateOpen) {
          skipped += 1;
          warnings.push(
            `${composeTenantDisplayName(tenant) || tenantUid}: skipped monthly charge (downpayment ${
              billingSnapshot.downpaymentState || "Missing"
            }).`
          );
          await setManagedTenantStatusByUid(tenantUid, billingSnapshot, request.auth.uid, {
            downpaymentExempt: Boolean(isDownpaymentExempt(tenant)),
          });
          continue;
        }

        const chargeType = "monthly_rent";
        const chargeId = buildChargeId(tenantUid, chargeType, billingPeriod);
        if (existingChargeIds.has(chargeId)) {
          skipped += 1;
          continue;
        }
        const chargeRef = db.collection(COLLECTIONS.CHARGES).doc(chargeId);

        const chargePayload = {
          id: chargeId,
          tenantUid,
          tenantId: normalizeText(tenant.id, 80),
          tenantEmail: normalizeEmail(tenant.email),
          tenantName: composeTenantDisplayName(tenant),
          room: normalizeText(tenant.room, 80),
          chargeType,
          billingPeriod,
          dueDate,
          amountDue,
          amountPaid: 0,
          balance: amountDue,
          status: deriveChargeStatus({
            balance: amountDue,
            amountDue,
            amountPaid: 0,
            dueDate,
            todayYmd,
          }),
          source: "system_generated",
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
          createdBy: request.auth.uid,
          updatedBy: request.auth.uid,
          voidedAt: null,
          voidedBy: "",
          voidReason: "",
        };

        await chargeRef.set(chargePayload, { merge: false });

        const auditRef = db.collection(COLLECTIONS.PAYMENT_AUDIT).doc();
        await auditRef.set({
          id: auditRef.id,
          action: "CREATE_CHARGE",
          entityType: "charge",
          entityId: chargeId,
          tenantUid,
          actorUid: request.auth.uid,
          reason: "generateMonthlyChargesV2",
          before: null,
          after: {
            id: chargeId,
            tenantUid,
            chargeType,
            billingPeriod,
            dueDate,
            amountDue,
            amountPaid: 0,
            balance: amountDue,
            status: chargePayload.status,
          },
          createdAt: FieldValue.serverTimestamp(),
        });

        created += 1;
        audited += 1;
        existingChargeIds.add(chargeId);
        tenantCharges.push(chargePayload);
        chargesByTenantUid.set(tenantUid, tenantCharges);

        const nextBillingSnapshot = deriveTenantBillingSnapshot(tenant, tenantCharges, todayYmd);
        await setManagedTenantStatusByUid(tenantUid, nextBillingSnapshot, request.auth.uid, {
          downpaymentExempt: Boolean(isDownpaymentExempt(tenant)),
        });
      } catch (error) {
        skipped += 1;
        const reason = error?.message || String(error);
        const tenantKey = tenantUid || normalizeText(tenant?._docId || tenant?.id, 160) || "unknown";
        warnings.push(`Tenant ${tenantKey}: ${reason}`);
        logger.error("generateMonthlyChargesV2 tenant failure", {
          tenantUid: tenantKey,
          error: reason,
        });
      }
    }

    return {
      ok: true,
      billingPeriod,
      dueDate,
      created,
      skipped,
      audited,
      warnings: warnings.slice(0, 30),
    };
  } catch (error) {
    if (error instanceof HttpsError) {
      throw error;
    }

    const detail = error?.message || String(error);
    logger.error("generateMonthlyChargesV2 fatal failure", {
      error: detail,
      adminUid: request?.auth?.uid || "",
      billingPeriod: normalizeText(request?.data?.billingPeriod, 20),
    });
    throw new HttpsError("internal", `generateMonthlyChargesV2 failed: ${detail}`);
  }
});

exports.recordPaymentV2 = onCall({ region: REGION }, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "You must be signed in.");
  }
  await assertAdmin(request.auth.uid);

  const tenantUid = normalizeText(request.data?.tenantUid, 160);
  if (!tenantUid) {
    throw new HttpsError("invalid-argument", "tenantUid is required.");
  }

  const totalAmount = normalizeNumber(request.data?.totalAmount, NaN);
  if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
    throw new HttpsError("invalid-argument", "totalAmount must be greater than 0.");
  }

  const method = normalizePaymentMethod(request.data?.method);
  const referenceNumber = normalizeText(request.data?.referenceNumber, 120);
  const notes = normalizeText(request.data?.notes, 500);
  const todayYmd = getCurrentYmdInTimezone();
  const paidOn = normalizeYmd(request.data?.paidOn) || todayYmd;

  const tenantProfile = await resolveManagedTenantByUid(tenantUid);
  const tenantName = composeTenantDisplayName(tenantProfile || {});
  const tenantEmail = normalizeEmail(tenantProfile?.email || request.data?.tenantEmail || "");
  const tenantId = tenantProfile?.id ?? request.data?.tenantId ?? "";
  const room = normalizeText(tenantProfile?.room || request.data?.room, 80);

  let resultPayload = null;

  await db.runTransaction(async (tx) => {
    const chargeQuery = db.collection(COLLECTIONS.CHARGES).where("tenantUid", "==", tenantUid);
    const chargeSnap = await tx.get(chargeQuery);
    if (chargeSnap.empty) {
      throw new HttpsError("failed-precondition", "No charges found for this tenant.");
    }

    const charges = chargeSnap.docs.map((doc) => ({ id: doc.id, _ref: doc.ref, ...(doc.data() || {}) }));
    const openCharges = charges
      .filter((charge) => !isVoidStatus(charge.status))
      .map((charge) => {
        const amountDue = Math.max(0, normalizeNumber(charge.amountDue, 0));
        const amountPaid = Math.max(0, normalizeNumber(charge.amountPaid, 0));
        const balance = Math.max(0, normalizeNumber(charge.balance, amountDue - amountPaid));
        return { ...charge, amountDue, amountPaid, balance };
      })
      .filter((charge) => charge.balance > 0)
      .sort((a, b) => {
        const byDate = compareYmd(a.dueDate, b.dueDate);
        if (byDate !== 0) return byDate;
        return String(a.id || "").localeCompare(String(b.id || ""));
      });

    if (openCharges.length === 0) {
      throw new HttpsError("failed-precondition", "There are no open balances for this tenant.");
    }

    let remaining = totalAmount;
    const allocations = [];
    const nextById = new Map(charges.map((charge) => [charge.id, { ...charge }]));

    openCharges.forEach((charge) => {
      if (remaining <= 0) return;
      const appliedAmount = Number(Math.min(charge.balance, remaining).toFixed(2));
      if (appliedAmount <= 0) return;

      remaining = Number((remaining - appliedAmount).toFixed(2));
      const nextAmountPaid = Number((charge.amountPaid + appliedAmount).toFixed(2));
      const nextBalance = Number(Math.max(0, charge.amountDue - nextAmountPaid).toFixed(2));
      const nextStatus = deriveChargeStatus({
        amountDue: charge.amountDue,
        amountPaid: nextAmountPaid,
        balance: nextBalance,
        dueDate: charge.dueDate,
        todayYmd,
      });

      tx.set(
        charge._ref,
        {
          amountPaid: nextAmountPaid,
          balance: nextBalance,
          status: nextStatus,
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: request.auth.uid,
        },
        { merge: true }
      );

      allocations.push({
        chargeId: charge.id,
        appliedAmount,
      });

      nextById.set(charge.id, {
        ...charge,
        amountPaid: nextAmountPaid,
        balance: nextBalance,
        status: nextStatus,
      });
    });

    if (allocations.length === 0) {
      throw new HttpsError("failed-precondition", "Could not allocate payment to open charges.");
    }

    const paymentRef = db.collection(COLLECTIONS.PAYMENTS).doc();
    const allocatedAmount = Number((totalAmount - remaining).toFixed(2));
    const paymentPayload = {
      id: paymentRef.id,
      tenantUid,
      tenantId,
      tenantEmail,
      tenantName,
      room,
      totalAmount: Number(totalAmount.toFixed(2)),
      allocatedAmount,
      unappliedAmount: Number(Math.max(0, remaining).toFixed(2)),
      method,
      referenceNumber,
      paidOn,
      status: "Posted",
      allocations,
      notes,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      createdBy: request.auth.uid,
      updatedBy: request.auth.uid,
      voidedAt: null,
      voidedBy: "",
      voidReason: "",
    };
    tx.set(paymentRef, paymentPayload, { merge: false });

    const auditRef = db.collection(COLLECTIONS.PAYMENT_AUDIT).doc();
    tx.set(auditRef, {
      id: auditRef.id,
      action: "POST_PAYMENT",
      entityType: "payment",
      entityId: paymentRef.id,
      tenantUid,
      actorUid: request.auth.uid,
      reason: "recordPaymentV2",
      before: null,
      after: {
        id: paymentRef.id,
        tenantUid,
        totalAmount: paymentPayload.totalAmount,
        allocatedAmount,
        unappliedAmount: paymentPayload.unappliedAmount,
        status: "Posted",
        paidOn,
        allocations,
      },
      createdAt: FieldValue.serverTimestamp(),
    });

    const nextCharges = [...nextById.values()];
    const billingSnapshot = deriveTenantBillingSnapshot(tenantProfile || {}, nextCharges, todayYmd);
    const tenantStatus = billingSnapshot.paymentStatus || "Pending";
    await setManagedTenantStatusInTransaction(tx, tenantUid, billingSnapshot, request.auth.uid, {
      downpaymentExempt: Boolean(isDownpaymentExempt(tenantProfile)),
    });

    resultPayload = {
      paymentId: paymentRef.id,
      tenantUid,
      totalAmount: paymentPayload.totalAmount,
      allocatedAmount,
      unappliedAmount: paymentPayload.unappliedAmount,
      allocations,
      tenantStatus,
      downpaymentState: billingSnapshot.downpaymentState || "",
    };
  });

  return {
    ok: true,
    ...resultPayload,
  };
});

exports.voidPaymentV2 = onCall({ region: REGION }, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "You must be signed in.");
  }
  await assertAdmin(request.auth.uid);

  const paymentId = normalizeText(request.data?.paymentId, 160);
  const reason = normalizeText(request.data?.reason, 280);

  if (!paymentId) {
    throw new HttpsError("invalid-argument", "paymentId is required.");
  }
  if (!reason) {
    throw new HttpsError("invalid-argument", "A void reason is required.");
  }

  const todayYmd = getCurrentYmdInTimezone();
  let resultPayload = null;
  let tenantProfileForStatus = null;

  try {
    const prePaymentSnap = await db.collection(COLLECTIONS.PAYMENTS).doc(paymentId).get();
    const preTenantUid = normalizeText(prePaymentSnap.data()?.tenantUid, 160);
    if (preTenantUid) {
      tenantProfileForStatus = await resolveManagedTenantByUid(preTenantUid);
    }
  } catch (error) {
    logger.warn("Could not resolve tenant profile before voidPaymentV2 transaction.", {
      paymentId,
      error: error?.message || String(error),
    });
  }

  await db.runTransaction(async (tx) => {
    const paymentRef = db.collection(COLLECTIONS.PAYMENTS).doc(paymentId);
    const paymentSnap = await tx.get(paymentRef);

    if (!paymentSnap.exists) {
      throw new HttpsError("not-found", "Payment record not found.");
    }

    const payment = paymentSnap.data() || {};
    if (String(payment.status || "").trim().toLowerCase() === "voided") {
      resultPayload = {
        paymentId,
        alreadyVoided: true,
      };
      return;
    }

    const tenantUid = normalizeText(payment.tenantUid, 160);
    if (!tenantUid) {
      throw new HttpsError("failed-precondition", "Payment record is missing tenantUid.");
    }

    const allocations = Array.isArray(payment.allocations) ? payment.allocations : [];
    const allocationRefs = allocations
      .map((allocation) => ({
        chargeId: normalizeText(allocation?.chargeId, 160),
        appliedAmount: Math.max(0, normalizeNumber(allocation?.appliedAmount, 0)),
      }))
      .filter((allocation) => allocation.chargeId && allocation.appliedAmount > 0);

    const chargesById = new Map();
    for (const allocation of allocationRefs) {
      const chargeRef = db.collection(COLLECTIONS.CHARGES).doc(allocation.chargeId);
      const chargeSnap = await tx.get(chargeRef);
      if (!chargeSnap.exists) continue;

      const charge = chargeSnap.data() || {};
      if (isVoidStatus(charge.status)) continue;

      const amountDue = Math.max(0, normalizeNumber(charge.amountDue, 0));
      const amountPaid = Math.max(0, normalizeNumber(charge.amountPaid, 0));
      const nextAmountPaid = Number(Math.max(0, amountPaid - allocation.appliedAmount).toFixed(2));
      const nextBalance = Number(Math.max(0, amountDue - nextAmountPaid).toFixed(2));
      const nextStatus = deriveChargeStatus({
        status: charge.status,
        amountDue,
        amountPaid: nextAmountPaid,
        balance: nextBalance,
        dueDate: charge.dueDate,
        todayYmd,
      });

      tx.set(
        chargeRef,
        {
          amountPaid: nextAmountPaid,
          balance: nextBalance,
          status: nextStatus,
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: request.auth.uid,
        },
        { merge: true }
      );

      chargesById.set(chargeRef.id, {
        id: chargeRef.id,
        ...charge,
        amountDue,
        amountPaid: nextAmountPaid,
        balance: nextBalance,
        status: nextStatus,
      });
    }

    const tenantChargeQuery = db.collection(COLLECTIONS.CHARGES).where("tenantUid", "==", tenantUid);
    const tenantChargeSnap = await tx.get(tenantChargeQuery);
    tenantChargeSnap.docs.forEach((doc) => {
      if (chargesById.has(doc.id)) return;
      chargesById.set(doc.id, { id: doc.id, ...(doc.data() || {}) });
    });

    const profileForStatus =
      tenantProfileForStatus && normalizeText(tenantProfileForStatus.uid, 160) === tenantUid
        ? tenantProfileForStatus
        : null;
    const billingSnapshot = deriveTenantBillingSnapshot(
      profileForStatus || {},
      [...chargesById.values()],
      todayYmd
    );
    const tenantStatus = billingSnapshot.paymentStatus || "Pending";
    await setManagedTenantStatusInTransaction(tx, tenantUid, billingSnapshot, request.auth.uid, {
      downpaymentExempt: Boolean(isDownpaymentExempt(profileForStatus)),
    });

    const before = {
      id: paymentId,
      status: payment.status || "Posted",
      totalAmount: normalizeNumber(payment.totalAmount, 0),
      paidOn: normalizeYmd(payment.paidOn),
      allocations: allocationRefs,
    };

    tx.set(
      paymentRef,
      {
        status: "Voided",
        voidReason: reason,
        voidedAt: FieldValue.serverTimestamp(),
        voidedBy: request.auth.uid,
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: request.auth.uid,
      },
      { merge: true }
    );

    const auditRef = db.collection(COLLECTIONS.PAYMENT_AUDIT).doc();
    tx.set(auditRef, {
      id: auditRef.id,
      action: "VOID_PAYMENT",
      entityType: "payment",
      entityId: paymentId,
      tenantUid,
      actorUid: request.auth.uid,
      reason,
      before,
      after: {
        ...before,
        status: "Voided",
        voidReason: reason,
      },
      createdAt: FieldValue.serverTimestamp(),
    });

    resultPayload = {
      paymentId,
      alreadyVoided: false,
      tenantUid,
      tenantStatus,
      downpaymentState: billingSnapshot.downpaymentState || "",
    };
  });

  return {
    ok: true,
    ...resultPayload,
  };
});

exports.migratePaymentsToV2 = onCall({ region: REGION }, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "You must be signed in.");
  }
  await assertAdmin(request.auth.uid);

  const dryRun = request.data?.dryRun !== false;
  const requestedOffset = Math.max(0, Math.floor(normalizeNumber(request.data?.offset, 0)));
  const requestedLimit = Math.floor(normalizeNumber(request.data?.limit, 200));
  const batchLimit = Math.min(Math.max(requestedLimit || 200, 1), 500);
  const todayYmd = getCurrentYmdInTimezone();

  const managedSnap = await db.collection(COLLECTIONS.MANAGED_TENANTS).get();
  const managedRows = managedSnap.docs.map((doc) => ({ _docId: doc.id, ...(doc.data() || {}) }));
  const managedByUid = new Map();
  const managedByEmail = new Map();
  const managedById = new Map();
  managedRows.forEach((row) => {
    const uid = normalizeText(row.uid, 160);
    const email = normalizeEmail(row.email);
    const id = normalizeText(row.id, 160);
    if (uid) managedByUid.set(uid, row);
    if (email) managedByEmail.set(email, row);
    if (id) managedById.set(id, row);
  });

  const primarySnap = await db.collection(COLLECTIONS.PAYMENTS).get();
  const legacySnap = await db.collection(COLLECTIONS.MANAGED_PAYMENTS).get();

  const mergedLegacy = new Map();
  legacySnap.docs.forEach((doc) => {
    const data = doc.data() || {};
    if (!isLegacyPaymentRecord(data)) return;
    mergedLegacy.set(doc.id, { legacyId: doc.id, source: COLLECTIONS.MANAGED_PAYMENTS, ...data });
  });
  primarySnap.docs.forEach((doc) => {
    const data = doc.data() || {};
    if (!isLegacyPaymentRecord(data)) return;
    mergedLegacy.set(doc.id, { legacyId: doc.id, source: COLLECTIONS.PAYMENTS, ...data });
  });

  const allMigrationRows = [...mergedLegacy.values()].sort((a, b) => {
    const left = normalizeText(a?.legacyId || a?.id, 200);
    const right = normalizeText(b?.legacyId || b?.id, 200);
    return left.localeCompare(right);
  });
  const migrationRows = allMigrationRows.slice(requestedOffset, requestedOffset + batchLimit);
  let processed = 0;
  let skipped = 0;
  let chargesCreated = 0;
  let paymentEventsCreated = 0;
  let tenantStatusesUpdated = 0;
  const warnings = [];
  const touchedTenantUids = new Set();

  for (const row of migrationRows) {
    processed += 1;

    const legacyId = normalizeText(row.legacyId || row.id, 160) || `legacy_${processed}`;
    const tenantUid =
      normalizeText(row.tenantUid, 160) ||
      normalizeText(row.uid, 160) ||
      normalizeText(managedById.get(normalizeText(row.tenantId, 160))?.uid, 160) ||
      normalizeText(managedByEmail.get(normalizeEmail(row.tenantEmail || row.email))?.uid, 160);

    if (!tenantUid) {
      skipped += 1;
      warnings.push(`Skipped ${legacyId}: missing tenantUid resolution.`);
      continue;
    }

    const managedTenant = managedByUid.get(tenantUid) || managedByEmail.get(normalizeEmail(row.tenantEmail)) || {};
    const chargeType = normalizeLegacyChargeType(row.type);
    const dueDate = normalizeYmd(row.dueDate || row.paidOn || row.createdAt || todayYmd);
    const billingPeriod = normalizeBillingPeriod(row.billingPeriod, dueDate || todayYmd);
    const resolvedDueDate = dueDate || computeDueDateFromPeriod(billingPeriod, 1);
    const amount = Math.max(0, normalizeNumber(row.amount, 0));

    if (!billingPeriod || amount <= 0) {
      skipped += 1;
      warnings.push(`Skipped ${legacyId}: missing billing period or amount.`);
      continue;
    }

    touchedTenantUids.add(tenantUid);

    const chargeId = buildChargeId(tenantUid, chargeType, billingPeriod);
    const chargeRef = db.collection(COLLECTIONS.CHARGES).doc(chargeId);
    const chargeSnap = await chargeRef.get();

    const rawStatus = String(row.status || "").trim().toLowerCase();
    const isPaidLegacy = rawStatus === "paid";
    const amountPaid = isPaidLegacy ? amount : 0;
    const balance = Number(Math.max(0, amount - amountPaid).toFixed(2));
    const chargeStatus = deriveChargeStatus({
      status: isPaidLegacy ? "Paid" : row.status,
      amountDue: amount,
      amountPaid,
      balance,
      dueDate: resolvedDueDate,
      todayYmd,
    });

    if (!chargeSnap.exists && !dryRun) {
      await chargeRef.set({
        id: chargeId,
        tenantUid,
        tenantId: row.tenantId ?? managedTenant.id ?? "",
        tenantEmail: normalizeEmail(row.tenantEmail || managedTenant.email),
        tenantName: normalizeText(
          row.tenant ||
            composeTenantDisplayName(managedTenant) ||
            `${normalizeText(row.firstName, 80)} ${normalizeText(row.lastName, 80)}`.trim(),
          160
        ),
        room: normalizeText(row.room || managedTenant.room, 80),
        chargeType,
        billingPeriod,
        dueDate: resolvedDueDate,
        amountDue: Number(amount.toFixed(2)),
        amountPaid: Number(amountPaid.toFixed(2)),
        balance,
        status: chargeStatus,
        source: "migrated",
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        createdBy: request.auth.uid,
        updatedBy: request.auth.uid,
        legacySource: row.source,
        legacyId,
      });
    }
    if (!chargeSnap.exists) chargesCreated += 1;

    if (isPaidLegacy) {
      const paymentId = `migr_${toSafeDocPart(legacyId)}`;
      const paymentRef = db.collection(COLLECTIONS.PAYMENTS).doc(paymentId);
      const paymentSnap = await paymentRef.get();
      if (!paymentSnap.exists) {
        if (!dryRun) {
          await paymentRef.set({
            id: paymentId,
            tenantUid,
            tenantId: row.tenantId ?? managedTenant.id ?? "",
            tenantEmail: normalizeEmail(row.tenantEmail || managedTenant.email),
            tenantName: normalizeText(row.tenant || composeTenantDisplayName(managedTenant), 160),
            room: normalizeText(row.room || managedTenant.room, 80),
            totalAmount: Number(amount.toFixed(2)),
            allocatedAmount: Number(amount.toFixed(2)),
            unappliedAmount: 0,
            method: normalizePaymentMethod(row.method),
            referenceNumber: normalizeText(row.referenceNumber, 120),
            paidOn: normalizeYmd(row.paidOn || row.dueDate || todayYmd),
            status: "Posted",
            allocations: [{ chargeId, appliedAmount: Number(amount.toFixed(2)) }],
            notes: normalizeText(row.notes, 500),
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
            createdBy: request.auth.uid,
            updatedBy: request.auth.uid,
            legacySource: row.source,
            legacyId,
          });

          const paymentAuditRef = db.collection(COLLECTIONS.PAYMENT_AUDIT).doc();
          await paymentAuditRef.set({
            id: paymentAuditRef.id,
            action: "MIGRATION_WRITE",
            entityType: "payment",
            entityId: paymentId,
            tenantUid,
            actorUid: request.auth.uid,
            reason: `Migrated legacy paid record ${legacyId}`,
            before: null,
            after: {
              paymentId,
              totalAmount: Number(amount.toFixed(2)),
              status: "Posted",
              paidOn: normalizeYmd(row.paidOn || row.dueDate || todayYmd),
              allocations: [{ chargeId, appliedAmount: Number(amount.toFixed(2)) }],
            },
            createdAt: FieldValue.serverTimestamp(),
          });
        }
        paymentEventsCreated += 1;
      }
    }

    if (!dryRun) {
      const auditRef = db.collection(COLLECTIONS.PAYMENT_AUDIT).doc();
      await auditRef.set({
        id: auditRef.id,
        action: "MIGRATION_WRITE",
        entityType: "charge",
        entityId: chargeId,
        tenantUid,
        actorUid: request.auth.uid,
        reason: `Migrated legacy payment record ${legacyId}`,
        before: null,
        after: {
          chargeId,
          chargeType,
          billingPeriod,
          amountDue: Number(amount.toFixed(2)),
          amountPaid: Number(amountPaid.toFixed(2)),
          balance,
          status: chargeStatus,
        },
        createdAt: FieldValue.serverTimestamp(),
      });
    }
  }

  if (!dryRun) {
    for (const tenantUid of touchedTenantUids) {
      try {
        await recomputeTenantPaymentStatusByUid(tenantUid, request.auth.uid, todayYmd);
        tenantStatusesUpdated += 1;
      } catch (error) {
        warnings.push(
          `Status sync failed for tenant ${tenantUid}: ${error?.message || String(error)}`
        );
      }
    }
  }

  return {
    ok: true,
    dryRun,
    offset: requestedOffset,
    limit: batchLimit,
    totalCandidates: allMigrationRows.length,
    nextOffset:
      requestedOffset + migrationRows.length < allMigrationRows.length
        ? requestedOffset + migrationRows.length
        : null,
    processed,
    skipped,
    chargesCreated,
    paymentEventsCreated,
    tenantStatusesUpdated,
    warnings: warnings.slice(0, 30),
  };
});
