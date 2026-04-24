const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const nodemailer = require("nodemailer");
const logger = require("firebase-functions/logger");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");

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
  TENANT_NOTIFICATIONS: "tenant_notifications",
  ARCHIVED_TENANT_DATA: "archived_tenant_data",
  PUBLIC_SETTINGS: "public_settings",
  NOTIFICATION_SETTINGS: "notification_settings",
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

function sanitizeText(value, maxLength = 160) {
  const normalized = normalizeText(value, maxLength);
  if (!normalized) return "";
  const lowered = normalized.trim().toLowerCase();
  if (lowered === "undefined" || lowered === "null" || lowered === "nan") return "";
  return normalized;
}

function sanitizeEmail(value) {
  const email = normalizeEmail(value);
  return isValidEmail(email) ? email : "";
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
    if (isValidEmail(email)) {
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
    } else {
      logger.info("Skipping auth lookup: invalid email format for pending application", {
        pendingId,
        email,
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
    if (isValidEmail(normalizedEmail)) {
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
    } else {
      logger.info("Skipping auth email lookup during rejection due to invalid email format", {
        normalizedEmail,
      });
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

exports.requestTenantPasswordResetEligibility = onCall({ region: REGION, cors: true }, async (request) => {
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

exports.submitPendingApplication = onCall({ region: REGION, cors: true }, async (request) => {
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

exports.approvePendingApplication = onCall({ region: REGION, cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "You must be signed in.");
  }

  try {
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

      // ── Duplicate Prevention: check if managed_tenants already exists ──
      const existingManagedSnap = await db
        .collection(COLLECTIONS.MANAGED_TENANTS)
        .where("uid", "==", tenantUid)
        .limit(1)
        .get();

      let managedTenantId;
      let reusingExisting = false;

      if (!existingManagedSnap.empty) {
        // Reuse the existing managed tenant doc instead of creating a duplicate
        const existingDoc = existingManagedSnap.docs[0];
        managedTenantId = Number(existingDoc.id) || Number(existingDoc.data()?.id) || Date.now();
        reusingExisting = true;
        logger.info("Reusing existing managed_tenants doc", {
          existingDocId: existingDoc.id,
          tenantUid,
        });
      } else {
        const counterSnap = await tx.get(counterRef);
        managedTenantId = Date.now();
        if (counterSnap.exists) {
          const current = Number(counterSnap.data()?.lastManagedTenantId);
          if (Number.isFinite(current) && current > 0) {
            managedTenantId = current + 1;
          }
        }
      }

      if (!reusingExisting) {
        tx.set(
          counterRef,
          {
            lastManagedTenantId: managedTenantId,
            updatedAt: now,
          },
          { merge: true }
        );
      }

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
          isDeleted: false,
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
  } catch (error) {
    if (error instanceof HttpsError) {
      throw error;
    }
    const detail = error?.message || String(error);
    logger.error("approvePendingApplication internal failure", {
      error: detail,
      adminUid: request?.auth?.uid || "",
      pendingId: request?.data?.pendingId || request?.data?.uid,
    });
    throw new HttpsError("internal", `Failed to approve application: ${detail}`);
  }
});

exports.rejectPendingApplication = onCall({ region: REGION, cors: true }, async (request) => {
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
      try {
        const tenantRef = db.collection(COLLECTIONS.TENANTS).doc(tenantUid);
        const tenantSnap = await tenantRef.get();
        // Only update an existing tenant document — do not create a new
        // tenants/{uid} document for rejected applications. Creating a
        // placeholder tenant record for rejected users causes confusion
        // and duplicate entries in the UI.
        if (tenantSnap.exists) {
          const now = FieldValue.serverTimestamp();
          await tenantRef.set(
            {
              approvalState: "rejected",
              rejectedAt: now,
              rejectedBy: request.auth.uid,
              updatedAt: now,
            },
            { merge: true }
          );
        } else {
          logger.info("Skipping tenant doc creation for rejection (no existing tenant doc)", {
            tenantUid,
            adminUid: request.auth.uid,
          });
        }
      } catch (err) {
        logger.warn("Failed to update tenant doc on rejection", {
          tenantUid,
          error: err?.message || String(err),
        });
      }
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

exports.deleteTenantCascade = onCall({ region: REGION, cors: true, timeoutSeconds: 120, memory: "512MiB" }, async (request) => {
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
        if (resolvedEmail && isValidEmail(resolvedEmail)) {
          try {
            const userByEmail = await getAuth().getUserByEmail(resolvedEmail);
            authUidDeleted = normalizeText(userByEmail?.uid, 160);
          } catch (emailErr) {
            if (emailErr?.code !== "auth/user-not-found") {
              throw emailErr;
            }
            // user not found by email, will try uid fallback below
          }
        }

        if (!authUidDeleted && resolvedUid) {
          try {
            const userByUid = await getAuth().getUser(resolvedUid);
            authUidDeleted = normalizeText(userByUid?.uid, 160);
          } catch (uidErr) {
            if (uidErr?.code !== "auth/user-not-found") {
              throw uidErr;
            }
          }
        }

        if (authUidDeleted) {
          if (request.data?.permanent === true) {
            await getAuth().deleteUser(authUidDeleted);
            logger.info(`Permanently deleted auth user ${authUidDeleted}`);
          } else {
            await getAuth().updateUser(authUidDeleted, { disabled: true });
            logger.info(`Disabled auth user ${authUidDeleted}`);
          }
          authDeleted = true;
        } else {
          logger.info("No auth account resolved, skipping auth modification.");
          authDeleted = true; // Mark as successful since it's already "gone"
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

    // Tenants doc(s) - only add if the document actually exists
    for (const uidCandidate of toUniqueNonEmpty([resolvedUid, providedUid])) {
      try {
        const tenantRef = db.collection(COLLECTIONS.TENANTS).doc(uidCandidate);
        const tenantSnap = await tenantRef.get();
        if (tenantSnap.exists) addRef(refsToDelete, tenantRef);
      } catch (error) {
        logger.warn('Could not verify tenants doc before marking deleted', {
          uidCandidate,
          error: error?.message || String(error),
        });
      }
    }

    // managed_tenants docs
    managedDocs.forEach((docSnap) => addRef(refsToDelete, docSnap.ref));

    const managedIdCandidates = toUniqueNonEmpty([managedTenantDocId, providedTenantId, resolvedTenantId, resolvedUid]);
    for (const managedDocIdCandidate of managedIdCandidates) {
      try {
        const candRef = managedCollection.doc(managedDocIdCandidate);
        const candSnap = await candRef.get();
        if (candSnap.exists) addRef(refsToDelete, candRef);
      } catch (error) {
        logger.warn('Could not verify managed_tenants doc before marking deleted', {
          managedDocIdCandidate,
          error: error?.message || String(error),
        });
      }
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

    // Pending application docs by id and email. Only add doc refs if they exist.
    for (const collectionName of PENDING_APPLICATION_COLLECTIONS) {
      for (const idCandidate of toUniqueNonEmpty([resolvedUid, providedUid, providedTenantId, resolvedTenantId])) {
        try {
          const ref = db.collection(collectionName).doc(idCandidate);
          const snap = await ref.get();
          if (snap.exists) addRef(refsToDelete, ref);
        } catch (error) {
          logger.warn('Could not verify pending application doc before marking deleted', {
            collectionName,
            idCandidate,
            error: error?.message || String(error),
          });
        }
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

    const deletionTimestamp = FieldValue.serverTimestamp();
    const expirationDateObj = new Date();
    expirationDateObj.setDate(expirationDateObj.getDate() + 30);

    for (let start = 0; start < allRefs.length; start += chunkSize) {
      const chunk = allRefs.slice(start, start + chunkSize);
      const batch = db.batch();
      const isPermanent = request.data?.permanent === true;
      chunk.forEach((ref) => {
        if (isPermanent) {
          batch.delete(ref);
        } else {
          batch.set(ref, {
            isDeleted: true,
            deletedAt: deletionTimestamp,
            expiresAt: Timestamp.fromDate(expirationDateObj),
          }, { merge: true });
        }
      });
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

exports.generateMonthlyChargesV2 = onCall({ region: REGION, cors: true }, async (request) => {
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
            `${composeTenantDisplayName(tenant) || tenantUid}: skipped monthly charge (downpayment ${billingSnapshot.downpaymentState || "Missing"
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

exports.recordPaymentV2 = onCall({ region: REGION, cors: true }, async (request) => {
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

exports.voidPaymentV2 = onCall({ region: REGION, cors: true }, async (request) => {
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

exports.migratePaymentsToV2 = onCall({ region: REGION, cors: true }, async (request) => {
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

// ══════════════════════════════════════════════════════════
// EMAIL & NOTIFICATION ENGINE
// ══════════════════════════════════════════════════════════

let cachedTransporter = null;

async function getEmailTransporter() {
  if (cachedTransporter) return cachedTransporter;

  const settingsSnap = await db.collection(COLLECTIONS.SETTINGS).doc("email").get();
  const settings = settingsSnap.exists ? settingsSnap.data() || {} : {};

  const host = normalizeText(settings.smtpHost || process.env.SMTP_HOST, 200) || "smtp.gmail.com";
  const port = normalizeNumber(settings.smtpPort || process.env.SMTP_PORT, 587);
  const secure = port === 465;
  const user = normalizeText(settings.smtpUser || process.env.SMTP_USER, 200);
  const pass = normalizeText(settings.smtpPass || process.env.SMTP_PASS, 200);

  if (!user || !pass) {
    logger.warn("Email SMTP credentials not configured. Skipping email send.");
    return null;
  }

  cachedTransporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
    pool: true,
    maxConnections: 3,
  });

  return cachedTransporter;
}

async function getPropertyName() {
  try {
    const snap = await db.collection(COLLECTIONS.PUBLIC_SETTINGS).doc("property").get();
    if (snap.exists) {
      return normalizeText(snap.data()?.propertyName, 120) || "Quarto Boarding House";
    }
  } catch (error) {
    logger.warn("Could not read property name for email template.", { error: error?.message });
  }
  return "Quarto Boarding House";
}

async function getNotificationSettings() {
  try {
    const snap = await db.collection(COLLECTIONS.SETTINGS).doc("notifications").get();
    if (snap.exists) return normalizeNotificationSettings(snap.data() || {});
  } catch (error) {
    logger.warn("Could not read notification settings.", { error: error?.message });
  }
  return normalizeNotificationSettings({
    emailEnabled: true,
    autoNotifyOnPayment: true,
    dueReminderEnabled: true,
    dueReminderDays: 3,
  });
}

function normalizeNotificationSettings(raw = {}) {
  const dueReminderDays = Math.max(1, Math.min(14, Math.floor(normalizeNumber(raw?.dueReminderDays, 3))));
  const dueReminderTime = Math.max(0, Math.min(23, Math.floor(normalizeNumber(raw?.dueReminderTime, 23))));
  const lateFeeModeRaw = normalizeText(raw?.lateFeeMode, 40).toLowerCase();
  const lateFeeMode = ["flat_once", "daily_flat", "percent_once"].includes(lateFeeModeRaw)
    ? lateFeeModeRaw
    : "flat_once";

  return {
    emailEnabled: raw?.emailEnabled !== false,
    autoNotifyOnPayment: raw?.autoNotifyOnPayment !== false,
    dueReminderEnabled: raw?.dueReminderEnabled !== false,
    dueReminderDays,
    dueReminderTime,
    overdueReminderEnabled: raw?.overdueReminderEnabled !== false,
    lateFeeEnabled: raw?.lateFeeEnabled === true,
    lateFeeMode,
    lateFeeValue: Math.max(0, normalizeNumber(raw?.lateFeeValue, 0)),
    lateFeeGraceDays: Math.max(0, Math.min(60, Math.floor(normalizeNumber(raw?.lateFeeGraceDays, 0)))),
  };
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildEmailHtml({
  propertyName,
  title,
  greeting,
  bodyLines,
  footerText,
  accentStart = "#0284c7",
  accentEnd = "#0369a1",
  badgeText = "",
}) {
  const safePropertyName = normalizeText(propertyName, 120) || "Quarto Boarding House";
  const safeTitle = normalizeText(title, 200) || "Notification";
  const safeGreeting = normalizeText(greeting, 200) || "Hello,";
  const lines = Array.isArray(bodyLines) ? bodyLines : [];
  const safeFooter = normalizeText(footerText, 300) || `Thank you, ${safePropertyName} Management`;
  const safeAccentStart = normalizeText(accentStart, 40) || "#0284c7";
  const safeAccentEnd = normalizeText(accentEnd, 40) || "#0369a1";
  const safeBadgeText = normalizeText(badgeText, 120);

  const bodyHtml = lines
    .map((line) => {
      if (typeof line === "object" && line.label && line.value !== undefined) {
        return `<tr><td style="padding:6px 12px;color:#64748b;font-size:14px;">${escapeHtml(line.label)}</td><td style="padding:6px 12px;font-weight:600;font-size:14px;color:#1e293b;">${escapeHtml(line.value)}</td></tr>`;
      }
      return `<tr><td colspan="2" style="padding:6px 12px;font-size:14px;color:#334155;">${escapeHtml(line)}</td></tr>`;
    })
    .join("");

  return `
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:'Segoe UI',Roboto,Arial,sans-serif;">
  <div style="max-width:560px;margin:24px auto;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
    <div style="background:linear-gradient(135deg,${safeAccentStart},${safeAccentEnd});padding:24px 28px;">
      <h1 style="margin:0;color:#ffffff;font-size:20px;font-weight:700;">${escapeHtml(safePropertyName)}</h1>
      <p style="margin:6px 0 0;color:#e2e8f0;font-size:13px;">${escapeHtml(safeTitle)}</p>
      ${safeBadgeText ? `<div style="margin-top:14px;"><span style="display:inline-block;padding:6px 10px;border-radius:999px;background:rgba(255,255,255,0.18);color:#ffffff;font-size:12px;font-weight:700;letter-spacing:0.02em;">${escapeHtml(safeBadgeText)}</span></div>` : ""}
    </div>
    <div style="padding:24px 28px;">
      <p style="margin:0 0 16px;font-size:15px;color:#334155;">${escapeHtml(safeGreeting)}</p>
      <table style="width:100%;border-collapse:collapse;margin-bottom:16px;">${bodyHtml}</table>
    </div>
    <div style="padding:16px 28px;background:#f8fafc;border-top:1px solid #e2e8f0;">
      <p style="margin:0;font-size:12px;color:#94a3b8;text-align:center;">${escapeHtml(safeFooter)}</p>
    </div>
  </div>
</body>
</html>
`.trim();
}

function calculateDaysUntilDue(dueDate, todayYmd) {
  const safeDue = normalizeYmd(dueDate);
  const safeToday = normalizeYmd(todayYmd) || getCurrentYmdInTimezone();
  if (!safeDue || !safeToday) return null;

  const [dueYear, dueMonth, dueDay] = safeDue.split("-").map(Number);
  const [todayYear, todayMonth, todayDay] = safeToday.split("-").map(Number);
  const dueDt = new Date(Date.UTC(dueYear, dueMonth - 1, dueDay));
  const todayDt = new Date(Date.UTC(todayYear, todayMonth - 1, todayDay));
  const diffMs = dueDt.getTime() - todayDt.getTime();
  return Math.round(diffMs / (1000 * 60 * 60 * 24));
}

function formatDayLabel(value) {
  const days = Math.abs(Math.floor(normalizeNumber(value, 0)));
  return `${days} day${days === 1 ? "" : "s"}`;
}

function describeLateFeePolicy(settings) {
  if (!settings?.lateFeeEnabled || normalizeNumber(settings?.lateFeeValue, 0) <= 0) {
    return "";
  }

  const graceDays = Math.max(0, Math.floor(normalizeNumber(settings?.lateFeeGraceDays, 0)));
  const graceText = graceDays > 0
    ? `after ${formatDayLabel(graceDays)} overdue`
    : "immediately after the due date";

  if (settings.lateFeeMode === "daily_flat") {
    return `Late fee policy: ${formatCurrencyPHP(settings.lateFeeValue)} is added per day ${graceText}.`;
  }

  if (settings.lateFeeMode === "percent_once") {
    return `Late fee policy: ${normalizeNumber(settings.lateFeeValue, 0).toLocaleString("en-PH", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}% of the unpaid balance is added once ${graceText}.`;
  }

  return `Late fee policy: ${formatCurrencyPHP(settings.lateFeeValue)} is added once ${graceText}.`;
}

function calculateLateFeeAmount(balance, actualDaysOverdue, settings) {
  const safeBalance = Math.max(0, normalizeNumber(balance, 0));
  const overdueDays = Math.max(0, Math.floor(normalizeNumber(actualDaysOverdue, 0)));
  if (!settings?.lateFeeEnabled || safeBalance <= 0 || overdueDays <= 0) {
    return 0;
  }

  const graceDays = Math.max(0, Math.floor(normalizeNumber(settings?.lateFeeGraceDays, 0)));
  const effectiveOverdueDays = Math.max(0, overdueDays - graceDays);
  if (effectiveOverdueDays <= 0) return 0;

  if (settings.lateFeeMode === "daily_flat") {
    return roundMoney(normalizeNumber(settings.lateFeeValue, 0) * effectiveOverdueDays);
  }

  if (settings.lateFeeMode === "percent_once") {
    return roundMoney(safeBalance * (normalizeNumber(settings.lateFeeValue, 0) / 100));
  }

  return roundMoney(normalizeNumber(settings.lateFeeValue, 0));
}

function resolveNotificationTemplate(daysUntilDue) {
  if (daysUntilDue == null) return "";
  if (daysUntilDue < 0) return "overdue_notice";
  if (daysUntilDue === 0) return "due_today";
  return "upcoming_reminder";
}

function getEmailThemeForTemplate(templateKey, context = {}) {
  if (templateKey === "payment_confirmed") {
    return {
      accentStart: "#15803d",
      accentEnd: "#166534",
      badgeText: "Payment Confirmation",
    };
  }

  if (templateKey === "due_today") {
    return {
      accentStart: "#F59E0B",
      accentEnd: "#D97706",
      badgeText: "Due Today",
    };
  }

  if (templateKey === "overdue_notice") {
    const overdueDays = Math.max(1, Math.floor(normalizeNumber(context.overdueDays, 1)));
    return {
      accentStart: "#EF4444",
      accentEnd: "#DC2626",
      badgeText: `${formatDayLabel(overdueDays)} overdue`,
    };
  }

  const dueInDays = Math.max(1, Math.floor(normalizeNumber(context.dueInDays, 1)));
  return {
    accentStart: "#3B82F6",
    accentEnd: "#2563EB",
    badgeText: `Due in ${formatDayLabel(dueInDays)}`,
  };
}

function formatCurrencyPHP(value) {
  const amount = Math.max(0, normalizeNumber(value, 0));
  return `₱${amount.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatDateReadable(ymd) {
  const match = String(ymd || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return String(ymd || "N/A");
  const dateObj = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(dateObj);
}

function buildDueDateRows(charges) {
  const dueDates = [...new Set((Array.isArray(charges) ? charges : [])
    .map((charge) => normalizeYmd(charge?.dueDate))
    .filter(Boolean))]
    .sort();

  if (dueDates.length === 0) return [];
  if (dueDates.length === 1) {
    return [{ label: "Due Date", value: formatDateReadable(dueDates[0]) }];
  }

  return [
    { label: "Oldest Due Date", value: formatDateReadable(dueDates[0]) },
    { label: "Latest Due Date", value: formatDateReadable(dueDates[dueDates.length - 1]) },
  ];
}

function buildReminderNotificationContent({
  propertyName,
  tenantFirstName,
  templateKey,
  charges,
  settings,
}) {
  const safeCharges = Array.isArray(charges) ? charges : [];
  const firstCharge = safeCharges[0] || {};
  const totalDue = roundMoney(safeCharges.reduce((sum, charge) => sum + Math.max(0, normalizeNumber(charge?.balance, 0)), 0));
  const chargeCount = safeCharges.length;
  const dueDate = normalizeYmd(firstCharge?.dueDate);
  const daysUntilDue = normalizeNumber(firstCharge?.daysUntilDue, 0);
  const overdueDays = templateKey === "overdue_notice"
    ? Math.max(...safeCharges.map((charge) => Math.abs(Math.min(0, normalizeNumber(charge?.daysUntilDue, 0)))))
    : 0;
  const lateFeeTotal = templateKey === "overdue_notice"
    ? roundMoney(safeCharges.reduce((sum, charge) => {
      const balance = Math.max(0, normalizeNumber(charge?.balance, 0));
      const actualOverdueDays = Math.abs(Math.min(0, normalizeNumber(charge?.daysUntilDue, 0)));
      return sum + calculateLateFeeAmount(balance, actualOverdueDays, settings);
    }, 0))
    : 0;
  const totalToSettle = roundMoney(totalDue + lateFeeTotal);
  const lateFeePolicyText = describeLateFeePolicy(settings);
  const dueRows = buildDueDateRows(safeCharges);

  let notificationType = templateKey;
  let notificationTitle = "Payment Reminder";
  let notificationMessage = `You have ${chargeCount} charge${chargeCount === 1 ? "" : "s"} totaling ${formatCurrencyPHP(totalDue)} due soon.`;
  let emailTitle = "Payment Reminder";
  let subject = `${propertyName} — Payment Reminder`;
  let bodyLines = [];
  let theme = getEmailThemeForTemplate(templateKey, {
    dueInDays: daysUntilDue,
    overdueDays,
  });

  if (templateKey === "overdue_notice") {
    notificationType = "overdue_notice";
    notificationTitle = `Payment Overdue by ${formatDayLabel(overdueDays)}`;
    notificationMessage = `You have ${chargeCount} overdue charge${chargeCount === 1 ? "" : "s"} totaling ${formatCurrencyPHP(totalDue)}.${lateFeeTotal > 0 ? ` Current late fees: ${formatCurrencyPHP(lateFeeTotal)}.` : ""} Please settle your balance immediately.`;
    emailTitle = `Payment Overdue — Overdue by ${formatDayLabel(overdueDays)}`;
    subject = `${propertyName} — URGENT: Overdue Payment: ${formatCurrencyPHP(totalDue)} due on ${formatDateReadable(dueDate)}`;
    bodyLines = [
      { label: "Due Date", value: formatDateReadable(dueDate) },
      { label: "Total Amount Due", value: formatCurrencyPHP(totalDue) },
      { label: "Number of Charges", value: String(chargeCount) },
      `Your payment is now overdue. Please settle immediately to avoid further penalties${lateFeePolicyText ? ` as per our policy: ${lateFeePolicyText.replace("Late fee policy: ", "")}` : "."}`,
    ];
  } else if (templateKey === "due_today") {
    notificationType = "due_today_notice";
    notificationTitle = "Payment Due Today";
    notificationMessage = `You have ${chargeCount} charge${chargeCount === 1 ? "" : "s"} totaling ${formatCurrencyPHP(totalDue)} due today.`;
    emailTitle = "Payment Reminder — Due Today";
    subject = `${propertyName} — Payment Due Today: ${formatCurrencyPHP(totalDue)} due on ${formatDateReadable(dueDate)}`;
    bodyLines = [
      { label: "Due Date", value: formatDateReadable(dueDate) },
      { label: "Total Amount Due", value: formatCurrencyPHP(totalDue) },
      { label: "Number of Charges", value: String(chargeCount) },
      `Please settle your payment today, ${formatDateReadable(dueDate)}, to avoid penalties.`,
    ];
  } else {
    notificationType = "upcoming_reminder";
    notificationTitle = `Payment Due in ${formatDayLabel(daysUntilDue)}`;
    notificationMessage = `You have ${chargeCount} charge${chargeCount === 1 ? "" : "s"} totaling ${formatCurrencyPHP(totalDue)} due in ${formatDayLabel(daysUntilDue)}.`;
    emailTitle = `Payment Reminder — Due in ${formatDayLabel(daysUntilDue)}`;
    subject = `${propertyName} — Payment Reminder: ${formatCurrencyPHP(totalDue)} due on ${formatDateReadable(dueDate)}`;
    bodyLines = [
      { label: "Due Date", value: formatDateReadable(dueDate) },
      { label: "Total Amount Due", value: formatCurrencyPHP(totalDue) },
      { label: "Number of Charges", value: String(chargeCount) },
      `Please settle your payment on or before ${formatDateReadable(dueDate)} to avoid penalties.`,
    ];
  }

  const html = buildEmailHtml({
    propertyName,
    title: emailTitle,
    greeting: `Hi ${tenantFirstName || "Tenant"},`,
    bodyLines,
    footerText: `This is an automated notification from ${propertyName}. If you have already settled this balance, please disregard this email.`,
    accentStart: theme.accentStart,
    accentEnd: theme.accentEnd,
    badgeText: theme.badgeText,
  });

  return {
    notificationType,
    notificationTitle,
    notificationMessage,
    subject,
    html,
    metadata: {
      templateKey,
      dueDate,
      totalDue,
      chargeCount,
      chargeIds: safeCharges.map((charge) => charge.id),
      daysUntilDue,
      overdueDays,
      lateFeeTotal,
      totalToSettle,
    },
  };
}

async function sendEmailNotification({ to, subject, html }) {
  const transporter = await getEmailTransporter();
  if (!transporter) {
    return { sent: false, error: "SMTP not configured" };
  }

  const from = normalizeText(transporter.options?.auth?.user, 200) || "noreply@quarto.app";

  try {
    await transporter.sendMail({ from, to, subject, html });
    return { sent: true, error: "" };
  } catch (error) {
    logger.error("Failed to send email notification.", { to, subject, error: error?.message });
    return { sent: false, error: error?.message || String(error) };
  }
}

async function createTenantNotification({
  tenantUid,
  tenantEmail,
  tenantName,
  type,
  title,
  message,
  metadata = {},
  emailSent = false,
  emailError = "",
  createdBy = "system",
}) {
  const notifRef = db.collection(COLLECTIONS.TENANT_NOTIFICATIONS).doc();
  const payload = {
    id: notifRef.id,
    tenantUid: normalizeText(tenantUid, 160),
    tenantEmail: normalizeEmail(tenantEmail),
    tenantName: normalizeText(tenantName, 160),
    type: normalizeText(type, 40) || "general",
    title: normalizeText(title, 200),
    message: normalizeText(message, 1000),
    metadata: metadata || {},
    emailSent: Boolean(emailSent),
    emailError: normalizeText(emailError, 300),
    read: false,
    createdAt: FieldValue.serverTimestamp(),
    createdBy: normalizeText(createdBy, 160),
  };

  await notifRef.set(payload);
  return payload;
}

// ── Payment Notification (semi-automated, admin-triggered) ──

exports.sendPaymentNotification = onCall({ region: REGION, cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "You must be signed in.");
  }
  await assertAdmin(request.auth.uid);

  const tenantUid = normalizeText(request.data?.tenantUid, 160);
  const paymentId = normalizeText(request.data?.paymentId, 160);
  const totalAmount = normalizeNumber(request.data?.totalAmount, 0);
  const method = normalizeText(request.data?.method, 40) || "Cash";
  const paidOn = normalizeText(request.data?.paidOn, 20) || getCurrentYmdInTimezone();
  const remainingBalance = normalizeNumber(request.data?.remainingBalance, 0);
  const tenantStatus = normalizeText(request.data?.tenantStatus, 40) || "Pending";
  const referenceNumber = normalizeText(request.data?.referenceNumber, 120);
  const recordNote = normalizeText(request.data?.recordNote, 500);

  if (!tenantUid) {
    throw new HttpsError("invalid-argument", "tenantUid is required.");
  }

  const settings = await getNotificationSettings();
  if (settings.autoNotifyOnPayment === false) {
    logger.info("Payment notification skipped because auto-notify is disabled.", {
      tenantUid,
      paymentId,
    });
    return {
      ok: true,
      skipped: true,
      reason: "autoNotifyOnPayment disabled",
      emailSent: false,
      emailError: "autoNotifyOnPayment disabled",
    };
  }

  const tenantProfile = await resolveManagedTenantByUid(tenantUid);
  const tenantName = composeTenantDisplayName(tenantProfile || {});
  const tenantEmail = normalizeEmail(tenantProfile?.email || request.data?.tenantEmail);
  const propertyName = await getPropertyName();

  const amountJustPaid = normalizeNumber(request.data?.amountPaid, totalAmount);
  const totalPaidSoFar = normalizeNumber(request.data?.newTotalPaid, totalAmount);

  const notifTitle = "Payment Confirmed";
  const notifMessage = `Your payment of ${formatCurrencyPHP(amountJustPaid)} via ${method} on ${formatDateReadable(paidOn)} has been confirmed.${remainingBalance > 0 ? ` Remaining balance: ${formatCurrencyPHP(remainingBalance)}.` : " Your account is fully paid."}`;

  let emailResult = { sent: false, error: "Email disabled" };

  if (settings.emailEnabled !== false && tenantEmail) {
    // Build body lines for the payment receipt email
    const bodyLines = [
      "We've recorded your payment successfully. Here is your payment breakdown:",
      { label: "Amount Just Paid", value: formatCurrencyPHP(amountJustPaid) },
      { label: "Payment Method", value: method },
    ];
    if (referenceNumber) {
      bodyLines.push({ label: "Reference Number", value: referenceNumber });
    }
    bodyLines.push(
      { label: "Date", value: formatDateReadable(paidOn) },
      "---",
      { label: "Total Amount Due", value: formatCurrencyPHP(totalAmount) },
      { label: "Total Paid So Far", value: formatCurrencyPHP(totalPaidSoFar) },
      { label: "Remaining Balance", value: remainingBalance > 0 ? formatCurrencyPHP(remainingBalance) : "₱0.00 (Fully Paid)" },
      { label: "Account Status", value: tenantStatus },
    );
    if (recordNote) {
      bodyLines.push("---", { label: "Note", value: recordNote });
    }

    const html = buildEmailHtml({
      propertyName,
      title: "Payment Confirmation",
      greeting: `Hi ${normalizeText(tenantProfile?.firstName, 80) || "Tenant"},`,
      bodyLines,
      footerText: `This is an automated notification from ${propertyName}. If you have questions, please contact your admin.`,
      accentStart: "#15803d",
      accentEnd: "#166534",
      badgeText: "Payment Confirmation",
    });

    emailResult = await sendEmailNotification({
      to: tenantEmail,
      subject: `${propertyName} — Payment Confirmed (${formatCurrencyPHP(totalAmount)})`,
      html,
    });
  }

  const notification = await createTenantNotification({
    tenantUid,
    tenantEmail,
    tenantName,
    type: "payment_confirmed",
    title: notifTitle,
    message: notifMessage,
    metadata: { paymentId, totalAmount, method, paidOn, remainingBalance, tenantStatus },
    emailSent: emailResult.sent,
    emailError: emailResult.error,
    createdBy: request.auth.uid,
  });

  logger.info("Payment notification sent.", {
    tenantUid,
    paymentId,
    emailSent: emailResult.sent,
    notificationId: notification.id,
  });

  return {
    ok: true,
    notificationId: notification.id,
    emailSent: emailResult.sent,
    emailError: emailResult.error,
  };
});

// ── Scheduled Due Date Reminders (3-day advance, runs daily) ──

exports.checkDueReminders = onSchedule(
  {
    schedule: "0 * * * *",
    timeZone: DEFAULT_TIMEZONE,
    region: REGION,
  },
  async () => {
    const settings = await getNotificationSettings();
    if (settings.dueReminderEnabled === false) {
      logger.info("Due date reminders are disabled. Skipping.");
      return;
    }

    const targetHour = normalizeNumber(settings.dueReminderTime, 23);
    const nowLocalStr = new Date().toLocaleString("en-US", { timeZone: DEFAULT_TIMEZONE, hour: "numeric", hour12: false });
    const currentHour = parseInt(nowLocalStr, 10) % 24;

    if (currentHour !== targetHour) {
      logger.info(`Not preferred time. Current hour: ${currentHour}, Target hour: ${targetHour}. Skipping.`);
      return;
    }

    const reminderDays = Math.max(1, Math.min(14, normalizeNumber(settings.dueReminderDays, 3)));
    const todayYmd = getCurrentYmdInTimezone();

    // Calculate the target date (N days from today)
    const todayParts = todayYmd.split("-").map(Number);
    const targetDate = new Date(Date.UTC(todayParts[0], todayParts[1] - 1, todayParts[2]));
    targetDate.setUTCDate(targetDate.getUTCDate() + reminderDays);
    const targetYmd = `${targetDate.getUTCFullYear()}-${String(targetDate.getUTCMonth() + 1).padStart(2, "0")}-${String(targetDate.getUTCDate()).padStart(2, "0")}`;

    logger.info("Checking due reminders.", { todayYmd, targetYmd, reminderDays });

    // Read reminder state to avoid duplicates
    const stateRef = db.collection(COLLECTIONS.META).doc("due_reminders_state");
    const stateSnap = await stateRef.get();
    const stateData = stateSnap.exists ? stateSnap.data() || {} : {};
    const processedIds = new Set(Array.isArray(stateData.processedChargeIds) ? stateData.processedChargeIds : []);
    const lastRunDate = normalizeText(stateData.lastRunDate, 20);

    // If run date changed, clear processed set for fresh cycle
    if (lastRunDate !== todayYmd) {
      processedIds.clear();
    }

    // Single query for all active managed tenants
    const tenantsSnap = await db.collection(COLLECTIONS.MANAGED_TENANTS).get();
    const tenantsByUid = new Map();
    const tenantsById = new Map();
    tenantsSnap.docs.forEach((doc) => {
      const data = doc.data() || {};
      const uid = normalizeText(data.uid, 160);
      const id = normalizeText(data.id, 160);
      const status = String(data.status || data.paymentStatus || "").trim().toLowerCase();
      if (status === "past" || status === "inactive" || status === "deleted") return;

      const payload = { _docId: doc.id, ...data };
      if (uid) tenantsByUid.set(uid, payload);
      if (id) tenantsById.set(id, payload);
    });

    // Query charges from both V2 (charges) and legacy (managed_payments, payments) collections
    // Filter at the DB level to reduce reads: only fetch non-paid records
    const [chargesSnap, managedPaymentsSnap, paymentsSnap] = await Promise.all([
      db.collection(COLLECTIONS.CHARGES).where("status", "!=", "Paid").get().catch(() => ({ docs: [], size: 0 })),
      db.collection(COLLECTIONS.MANAGED_PAYMENTS).where("status", "!=", "Paid").get().catch(() => ({ docs: [], size: 0 })),
      db.collection(COLLECTIONS.PAYMENTS).where("status", "!=", "Paid").get().catch(() => ({ docs: [], size: 0 })),
    ]);
    const chargesToNotify = [];

    logger.info("Scanning charges from all collections.", {
      v2Charges: chargesSnap.size,
      legacyManagedPayments: managedPaymentsSnap.size,
      legacyPayments: paymentsSnap.size,
      activeTenants: tenantsSnap.size,
    });

    // Helper to process a charge-like document
    const processChargeDoc = (doc, source) => {
      const raw = doc.data() || {};
      const charge = { id: doc.id, ...raw, _source: source };
      const rawTenantUid = normalizeText(charge.tenantUid, 160);
      const rawTenantId = normalizeText(charge.tenantId, 160);
      const dueDate = normalizeYmd(charge.dueDate);

      // For V2 charges, use balance field; for legacy, compute from amount/status
      let balance;
      if (source === "charges") {
        balance = Math.max(0, normalizeNumber(charge.balance, normalizeNumber(charge.amountDue, 0) - normalizeNumber(charge.amountPaid, 0)));
      } else {
        // Legacy records: if status is paid, balance is 0; otherwise balance = amount
        const legacyStatus = String(charge.status || "").trim().toLowerCase();
        if (legacyStatus === "paid") return; // already paid, skip
        balance = Math.max(0, normalizeNumber(charge.amount, normalizeNumber(charge.amountDue, 0)));
      }

      if (!dueDate || balance <= 0) return;
      if (isVoidStatus(charge.status)) return;
      if (dueDate > targetYmd) return; // skip charges due beyond the reminder window; include overdue + today + upcoming
      if (processedIds.has(doc.id)) return;

      let tenant = tenantsByUid.get(rawTenantUid);
      if (!tenant && rawTenantId) {
        tenant = tenantsById.get(rawTenantId);
      }
      // For legacy records, also try matching by tenant name
      if (!tenant && charge.tenant) {
        for (const [, t] of tenantsByUid) {
          const tName = composeTenantDisplayName(t).toLowerCase();
          if (tName && tName === String(charge.tenant || "").trim().toLowerCase()) {
            tenant = t;
            break;
          }
        }
      }

      if (!tenant) return;

      chargesToNotify.push({ charge: { ...charge, balance, dueDate }, tenant });
    };

    // Scan V2 charges
    chargesSnap.docs.forEach((doc) => processChargeDoc(doc, "charges"));

    // Scan legacy managed_payments (skip V2-style payment events)
    const seenLegacyIds = new Set();
    managedPaymentsSnap.docs.forEach((doc) => {
      const raw = doc.data() || {};
      // Skip V2 payment events (they have allocations array or totalAmount)
      if (Array.isArray(raw.allocations) || raw.totalAmount != null) return;
      seenLegacyIds.add(doc.id);
      processChargeDoc(doc, "managed_payments");
    });

    // Scan legacy payments (skip duplicates already seen in managed_payments)
    paymentsSnap.docs.forEach((doc) => {
      const raw = doc.data() || {};
      if (Array.isArray(raw.allocations) || raw.totalAmount != null) return;
      if (seenLegacyIds.has(doc.id)) return;
      processChargeDoc(doc, "payments");
    });

    if (chargesToNotify.length === 0) {
      logger.info("No charges due in target window. Nothing to notify.", { targetYmd });
      await stateRef.set({ lastRunDate: todayYmd, processedChargeIds: [...processedIds], updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return;
    }

    const propertyName = await getPropertyName();
    let emailsSent = 0;
    let notificationsCreated = 0;
    const newProcessedIds = [...processedIds];

    // Group charges by tenant to avoid multiple emails per tenant
    const chargesByTenant = new Map();
    chargesToNotify.forEach(({ charge, tenant }) => {
      const uid = normalizeText(charge.tenantUid, 160);
      if (!chargesByTenant.has(uid)) {
        chargesByTenant.set(uid, { tenant, charges: [] });
      }
      chargesByTenant.get(uid).charges.push(charge);
    });

    for (const [tenantUid, { tenant, charges }] of chargesByTenant) {
      const tenantName = composeTenantDisplayName(tenant);
      const tenantEmail = normalizeEmail(tenant.email);
      const firstName = normalizeText(tenant.firstName, 80) || "Tenant";

      const totalDue = charges.reduce((sum, c) => sum + Math.max(0, normalizeNumber(c.balance, 0)), 0);
      const dueDate = normalizeYmd(charges[0]?.dueDate);

      // Calculate actual days left based on the charge due date vs today
      const dueParts = dueDate.split("-").map(Number);
      const dueDt = new Date(Date.UTC(dueParts[0], dueParts[1] - 1, dueParts[2]));
      const todayPartsLocal = todayYmd.split("-").map(Number);
      const todayDt = new Date(Date.UTC(todayPartsLocal[0], todayPartsLocal[1] - 1, todayPartsLocal[2]));
      const diffMs = dueDt.getTime() - todayDt.getTime();
      const actualDays = Math.round(diffMs / (1000 * 60 * 60 * 24));

      let notifTitle;
      if (actualDays < 0) {
        const overdueDays = Math.abs(actualDays);
        notifTitle = `Payment Overdue by ${overdueDays} Day${overdueDays > 1 ? "s" : ""}`;
      } else if (actualDays === 0) {
        notifTitle = "Payment Due Today";
      } else {
        notifTitle = `Payment Due in ${actualDays} Day${actualDays > 1 ? "s" : ""}`;
      }

      const notifMessage = actualDays < 0
        ? `You have ${charges.length} overdue charge${charges.length > 1 ? "s" : ""} totaling ${formatCurrencyPHP(totalDue)}. The due date was ${formatDateReadable(dueDate)}. Please settle your balance immediately.`
        : `You have ${charges.length} charge${charges.length > 1 ? "s" : ""} totaling ${formatCurrencyPHP(totalDue)} due on ${formatDateReadable(dueDate)}. Please prepare your payment to avoid late fees.`;

      let emailResult = { sent: false, error: "" };

      if (settings.emailEnabled !== false && tenantEmail) {
        let emailStatus = "";
        let accentStart = "";
        let accentEnd = "";
        let subtext = "";
        let footerInstruction = "";

        if (actualDays > 0) {
          emailStatus = "Payment Reminder";
          accentStart = "#3B82F6"; // Blue
          accentEnd = "#2563EB";
          subtext = `Payment Reminder — Due in ${actualDays} day${actualDays > 1 ? "s" : ""}`;
          footerInstruction = `Please settle your payment on or before ${formatDateReadable(dueDate)} to avoid penalties.`;
        } else if (actualDays === 0) {
          emailStatus = "Payment Due Today";
          accentStart = "#F59E0B"; // Orange
          accentEnd = "#D97706";
          subtext = "Payment Reminder — Due Today";
          footerInstruction = `Please settle your payment today, ${formatDateReadable(dueDate)}, to avoid penalties.`;
        } else {
          emailStatus = "URGENT: Overdue Payment";
          accentStart = "#EF4444"; // Red
          accentEnd = "#DC2626";
          const overdueDays = Math.abs(actualDays);
          subtext = `Payment Overdue — Overdue by ${overdueDays} day${overdueDays > 1 ? "s" : ""}`;

          const penaltyRule = describeLateFeePolicy(settings);
          footerInstruction = `Your payment is now overdue. Please settle immediately to avoid further penalties${penaltyRule ? ` as per our policy: ${penaltyRule.replace("Late fee policy: ", "")}` : "."}`;
        }

        const bodyLines = [
          { label: "Due Date", value: formatDateReadable(dueDate) },
          { label: "Total Amount Due", value: formatCurrencyPHP(totalDue) },
          { label: "Number of Charges", value: String(charges.length) },
          footerInstruction,
        ];

        const html = buildEmailHtml({
          propertyName,
          title: subtext,
          greeting: `Hi ${tenantName},`,
          bodyLines,
          footerText: `This is an automated reminder from ${propertyName}. If you've already made your payment, please disregard this email.`,
          accentStart,
          accentEnd,
        });

        emailResult = await sendEmailNotification({
          to: tenantEmail,
          subject: `${propertyName} — ${emailStatus}: ${formatCurrencyPHP(totalDue)} due on ${formatDateReadable(dueDate)}`,
          html,
        });

        if (emailResult.sent) emailsSent += 1;
      }

      await createTenantNotification({
        tenantUid,
        tenantEmail,
        tenantName,
        type: "due_reminder",
        title: notifTitle,
        message: notifMessage,
        metadata: {
          dueDate,
          totalDue,
          chargeCount: charges.length,
          chargeIds: charges.map((c) => c.id),
          reminderDays,
        },
        emailSent: emailResult.sent,
        emailError: emailResult.error,
        createdBy: "system",
      });

      notificationsCreated += 1;
      charges.forEach((c) => newProcessedIds.push(c.id));
    }

    // Update state
    await stateRef.set(
      {
        lastRunDate: todayYmd,
        processedChargeIds: newProcessedIds,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    logger.info("Due reminder check completed.", {
      targetYmd,
      tenantsNotified: notificationsCreated,
      emailsSent,
      chargesProcessed: chargesToNotify.length,
    });
  }
);

// ── Mark Notification Read (tenant-callable) ──

exports.markNotificationRead = onCall({ region: REGION, cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "You must be signed in.");
  }

  const notificationId = normalizeText(request.data?.notificationId, 160);
  if (!notificationId) {
    throw new HttpsError("invalid-argument", "notificationId is required.");
  }

  const notifRef = db.collection(COLLECTIONS.TENANT_NOTIFICATIONS).doc(notificationId);
  const notifSnap = await notifRef.get();

  if (!notifSnap.exists) {
    throw new HttpsError("not-found", "Notification not found.");
  }

  const notifData = notifSnap.data() || {};
  if (notifData.tenantUid !== request.auth.uid) {
    throw new HttpsError("permission-denied", "You can only mark your own notifications as read.");
  }

  await notifRef.set({ read: true, readAt: FieldValue.serverTimestamp() }, { merge: true });

  return { ok: true };
});

// ══════════════════════════════════════════════════════════
// TENANT DATA ARCHIVAL & RESTORATION
// ══════════════════════════════════════════════════════════

exports.archiveTenantData = onCall({ region: REGION, cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "You must be signed in.");
  }
  await assertAdmin(request.auth.uid);

  const tenantUid = normalizeText(request.data?.tenantUid, 160);
  if (!tenantUid) {
    throw new HttpsError("invalid-argument", "tenantUid is required.");
  }

  // Gather tenant data
  const tenantProfile = await resolveManagedTenantByUid(tenantUid);
  if (!tenantProfile) {
    throw new HttpsError("not-found", "Managed tenant not found.");
  }

  const tenantName = sanitizeText(composeTenantDisplayName(tenantProfile), 160);
  const tenantEmail = sanitizeEmail(tenantProfile.email);

  // Snapshot payments
  const paymentsSnap = await db.collection(COLLECTIONS.PAYMENTS).where("tenantUid", "==", tenantUid).get();
  const previousPayments = paymentsSnap.docs.map((doc) => {
    const data = doc.data() || {};
    // Convert Timestamps to ISO strings for serialization
    const serialized = {};
    Object.entries(data).forEach(([key, val]) => {
      if (val && typeof val.toDate === "function") {
        serialized[key] = val.toDate().toISOString();
      } else {
        serialized[key] = val;
      }
    });
    return { _docId: doc.id, ...serialized };
  });

  // Snapshot charges
  const chargesSnap = await db.collection(COLLECTIONS.CHARGES).where("tenantUid", "==", tenantUid).get();
  const previousCharges = chargesSnap.docs.map((doc) => {
    const data = doc.data() || {};
    const serialized = {};
    Object.entries(data).forEach(([key, val]) => {
      if (val && typeof val.toDate === "function") {
        serialized[key] = val.toDate().toISOString();
      } else {
        serialized[key] = val;
      }
    });
    return { _docId: doc.id, ...serialized };
  });

  // Save archive
  const archiveRef = db.collection(COLLECTIONS.ARCHIVED_TENANT_DATA).doc(tenantUid);
  await archiveRef.set({
    tenantUid,
    tenantEmail,
    tenantName,
    previousRoom: sanitizeText(tenantProfile.room, 80),
    previousRent: normalizeNumber(tenantProfile.rent, 0),
    previousPayments,
    previousCharges,
    previousProfile: {
      firstName: sanitizeText(tenantProfile.firstName, 80),
      lastName: sanitizeText(tenantProfile.lastName, 80),
      phone: sanitizeText(tenantProfile.phone, 40),
      checkin: sanitizeText(tenantProfile.checkin, 40),
      leaseEnd: sanitizeText(tenantProfile.leaseEnd, 40),
    },
    archivedAt: FieldValue.serverTimestamp(),
    archivedBy: request.auth.uid,
    restoredAt: null,
    status: "archived",
  });

  // Set tenant status to inactive
  const managedSnap = await db.collection(COLLECTIONS.MANAGED_TENANTS).where("uid", "==", tenantUid).limit(5).get();
  const batch = db.batch();
  managedSnap.docs.forEach((doc) => {
    batch.set(doc.ref, {
      status: "Past",
      paymentStatus: "Archived",
      archivedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: request.auth.uid,
    }, { merge: true });
  });
  await batch.commit();

  logger.info("Tenant data archived.", {
    tenantUid,
    tenantName,
    paymentsArchived: previousPayments.length,
    chargesArchived: previousCharges.length,
    adminUid: request.auth.uid,
  });

  return {
    ok: true,
    tenantUid,
    tenantName,
    paymentsArchived: previousPayments.length,
    chargesArchived: previousCharges.length,
  };
});

exports.restoreTenantData = onCall({ region: REGION, cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "You must be signed in.");
  }
  await assertAdmin(request.auth.uid);

  const tenantUid = normalizeText(request.data?.tenantUid, 160);
  const restorePayments = request.data?.restorePayments !== false;

  if (!tenantUid) {
    throw new HttpsError("invalid-argument", "tenantUid is required.");
  }

  const archiveRef = db.collection(COLLECTIONS.ARCHIVED_TENANT_DATA).doc(tenantUid);
  const archiveSnap = await archiveRef.get();

  if (!archiveSnap.exists) {
    throw new HttpsError("not-found", "No archived data found for this tenant.");
  }

  const archiveData = archiveSnap.data() || {};
  if (archiveData.status === "restored") {
    return {
      ok: true,
      alreadyRestored: true,
      tenantUid,
    };
  }

  // Reactivate managed tenant
  const managedSnap = await db.collection(COLLECTIONS.MANAGED_TENANTS).where("uid", "==", tenantUid).limit(5).get();
  const batch = db.batch();

  if (managedSnap.empty) {
    // Recreate managed tenant from archive
    const managedRef = db.collection(COLLECTIONS.MANAGED_TENANTS).doc(tenantUid);
    batch.set(managedRef, {
      uid: tenantUid,
      email: sanitizeEmail(archiveData.tenantEmail),
      firstName: sanitizeText(archiveData.previousProfile?.firstName, 80),
      lastName: sanitizeText(archiveData.previousProfile?.lastName, 80),
      phone: sanitizeText(archiveData.previousProfile?.phone, 40),
      room: sanitizeText(archiveData.previousRoom, 80),
      rent: normalizeNumber(archiveData.previousRent, 0),
      status: "Active",
      paymentStatus: "Pending",
      restoredAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: request.auth.uid,
    });
  } else {
    managedSnap.docs.forEach((doc) => {
      batch.set(doc.ref, {
        status: "Active",
        paymentStatus: "Pending",
        restoredAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        updatedBy: request.auth.uid,
      }, { merge: true });
    });
  }

  // Restore charges if requested
  let chargesRestored = 0;
  if (restorePayments && Array.isArray(archiveData.previousCharges)) {
    for (const charge of archiveData.previousCharges) {
      const chargeId = normalizeText(charge?._docId || charge?.id, 160);
      if (!chargeId) continue;
      const chargeRef = db.collection(COLLECTIONS.CHARGES).doc(chargeId);
      const existingSnap = await chargeRef.get();
      if (!existingSnap.exists) {
        const { _docId, ...chargeData } = charge;
        batch.set(chargeRef, {
          ...chargeData,
          restoredAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: request.auth.uid,
        });
        chargesRestored += 1;
      }
    }
  }

  // Mark archive as restored
  batch.set(archiveRef, {
    status: "restored",
    restoredAt: FieldValue.serverTimestamp(),
    restoredBy: request.auth.uid,
  }, { merge: true });

  await batch.commit();

  // Recompute payment status
  try {
    await recomputeTenantPaymentStatusByUid(tenantUid, request.auth.uid);
  } catch (error) {
    logger.warn("Could not recompute payment status after restore.", { tenantUid, error: error?.message });
  }

  logger.info("Tenant data restored.", {
    tenantUid,
    restorePayments,
    chargesRestored,
    adminUid: request.auth.uid,
  });

  return {
    ok: true,
    tenantUid,
    alreadyRestored: false,
    chargesRestored,
  };
});

exports.getArchivedTenantData = onCall({ region: REGION, cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "You must be signed in.");
  }
  await assertAdmin(request.auth.uid);

  const tenantUid = normalizeText(request.data?.tenantUid, 160);
  const tenantEmail = normalizeEmail(request.data?.tenantEmail);

  if (!tenantUid && !tenantEmail) {
    throw new HttpsError("invalid-argument", "tenantUid or tenantEmail is required.");
  }

  let archiveData = null;

  if (tenantUid) {
    const snap = await db.collection(COLLECTIONS.ARCHIVED_TENANT_DATA).doc(tenantUid).get();
    if (snap.exists) archiveData = snap.data();
  }

  if (!archiveData && tenantEmail) {
    const querySnap = await db.collection(COLLECTIONS.ARCHIVED_TENANT_DATA)
      .where("tenantEmail", "==", tenantEmail)
      .limit(1)
      .get();
    if (!querySnap.empty) archiveData = querySnap.docs[0].data();
  }

  if (!archiveData) {
    return { ok: true, found: false };
  }

  return {
    ok: true,
    found: true,
    tenantUid: normalizeText(archiveData.tenantUid, 160),
    tenantName: normalizeText(archiveData.tenantName, 160),
    tenantEmail: normalizeEmail(archiveData.tenantEmail),
    previousRoom: normalizeText(archiveData.previousRoom, 80),
    previousRent: normalizeNumber(archiveData.previousRent, 0),
    paymentsCount: Array.isArray(archiveData.previousPayments) ? archiveData.previousPayments.length : 0,
    chargesCount: Array.isArray(archiveData.previousCharges) ? archiveData.previousCharges.length : 0,
    archivedAt: archiveData.archivedAt,
    status: normalizeText(archiveData.status, 20),
  };
});


/**
 * RESTORE SOFT DELETED TENANT
 * Re-enables the Auth account and sets 'isDeleted: false' on all related documents.
 */
exports.restoreTenantSoftDelete = onCall({ region: REGION, timeoutSeconds: 120, memory: "256MiB", cors: true }, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "You must be signed in.");
  }

  await assertAdmin(request.auth.uid);

  const tenantUid = normalizeText(request.data?.tenantUid, 160);
  const tenantEmailRaw = request.data?.tenantEmail;
  const tenantEmail = sanitizeEmail(tenantEmailRaw);

  if (!tenantUid && !tenantEmail) {
    throw new HttpsError("invalid-argument", "Either tenantUid or tenantEmail is required.");
  }

  try {
    let resolvedUid = tenantUid;
    let resolvedEmail = tenantEmail;

    // Resolve UID if only email is provided and it's valid
    if (!resolvedUid && resolvedEmail) {
      try {
        const user = await getAuth().getUserByEmail(resolvedEmail);
        resolvedUid = user.uid;
      } catch (err) {
        if (err?.code === 'auth/user-not-found') {
          logger.warn('Auth user not found for provided email during restore', { tenantEmail: resolvedEmail });
        } else {
          logger.warn('Error looking up auth user by email during restore', { tenantEmail: resolvedEmail, error: err?.message || String(err) });
        }
      }
    }

    if (!resolvedUid) {
      throw new HttpsError("not-found", "Could not resolve tenant identity.");
    }

    // 1. Re-enable the Auth account (if it exists)
    try {
      logger.info(`Checking Auth account for UID: ${resolvedUid}`);
      const authUser = await getAuth().getUser(resolvedUid);
      if (authUser.disabled) {
        await getAuth().updateUser(resolvedUid, { disabled: false });
        logger.info(`Auth account re-enabled for UID: ${resolvedUid}`);
      } else {
        logger.info(`Auth account was already enabled for UID: ${resolvedUid}`);
      }
    } catch (authError) {
      if (authError.code === 'auth/user-not-found') {
        logger.warn(`Auth account not found for UID: ${resolvedUid}. Skipping auth restoration but proceeding with data recovery.`);
      } else {
        logger.error(`Unexpected error during Auth restoration: ${authError.message}`);
        // We still proceed with Firestore restoration even if Auth fails
      }
    }

    // 2. Find all documents with isDeleted: true for this tenant
    const refsToRestore = new Map();

    const addQueryRefs = async (collectionName, field, value) => {
      if (!value) return;
      const snap = await db.collection(collectionName)
        .where(field, "==", value)
        .where("isDeleted", "==", true)
        .get();
      snap.docs.forEach((doc) => refsToRestore.set(doc.ref.path, doc.ref));
    };

    // Gather refs across all collections
    await addQueryRefs(COLLECTIONS.TENANTS, "__name__", resolvedUid);
    await addQueryRefs(COLLECTIONS.MANAGED_TENANTS, "uid", resolvedUid);
    await addQueryRefs(COLLECTIONS.MANAGED_TENANTS, "email", resolvedEmail);
    await addQueryRefs(COLLECTIONS.PENDING_APPLICATION, "uid", resolvedUid);
    await addQueryRefs(COLLECTIONS.PAYMENTS, "tenantUid", resolvedUid);
    await addQueryRefs(COLLECTIONS.MANAGED_PAYMENTS, "tenantUid", resolvedUid);
    await addQueryRefs(COLLECTIONS.CHARGES, "tenantUid", resolvedUid);
    await addQueryRefs("supportTickets", "tenantID", resolvedUid);
    await addQueryRefs("promissory_request", "tenantID", resolvedUid);

    const allRefs = [...refsToRestore.values()];
    const chunkSize = 400;
    let restoredDocs = 0;

    for (let start = 0; start < allRefs.length; start += chunkSize) {
      const chunk = allRefs.slice(start, start + chunkSize);
      const batch = db.batch();
      chunk.forEach((ref) => {
        batch.set(ref, {
          isDeleted: false,
          deletedAt: null,
          expiresAt: null,
          deletionTimestamp: null,
          expirationDate: null,
          updatedAt: FieldValue.serverTimestamp(),
          updatedBy: request.auth.uid
        }, { merge: true });
      });
      await batch.commit();
      restoredDocs += chunk.length;
    }

    logger.info("Tenant restore completed", {
      adminUid: request.auth.uid,
      tenantUid: resolvedUid,
      restoredDocs
    });

    return { ok: true, restoredDocs, tenantUid: resolvedUid };
  } catch (error) {
    logger.error("restoreTenantSoftDelete failure", error);
    throw new HttpsError("internal", error.message || "Failed to restore tenant.");
  }
});
