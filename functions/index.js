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
  PENDING_APPLICATION_LEGACY: "pendingApproval",
  META: "_meta",
};
const PENDING_APPLICATION_COLLECTIONS = [
  COLLECTIONS.PENDING_APPLICATION,
  COLLECTIONS.PENDING_APPLICATION_ALIAS,
  COLLECTIONS.PENDING_APPLICATION_LEGACY,
];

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
  const pendingLegacyRef = db.collection(COLLECTIONS.PENDING_APPLICATION_LEGACY).doc(uid);
  const tenantRef = db.collection(COLLECTIONS.TENANTS).doc(uid);

  const [pendingSnap, pendingAliasSnap, pendingLegacySnap, tenantSnap] = await Promise.all([
    pendingRef.get(),
    pendingAliasRef.get(),
    pendingLegacyRef.get(),
    tenantRef.get(),
  ]);

  const existingPendingSnap = pendingSnap.exists
    ? pendingSnap
    : pendingAliasSnap.exists
      ? pendingAliasSnap
      : pendingLegacySnap;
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
    pendingLegacyRef.set(pendingPayload, { merge: true }),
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
  const pendingLegacyRef = db.collection(COLLECTIONS.PENDING_APPLICATION_LEGACY).doc(pendingId);
  const counterRef = db.collection(COLLECTIONS.META).doc("managed_tenants_counter");
  const [pendingPrecheckSnap, pendingAliasPrecheckSnap, pendingLegacyPrecheckSnap] = await Promise.all([
    pendingRef.get(),
    pendingAliasRef.get(),
    pendingLegacyRef.get(),
  ]);
  const precheckSnap = pendingPrecheckSnap.exists
    ? pendingPrecheckSnap
    : pendingAliasPrecheckSnap.exists
      ? pendingAliasPrecheckSnap
      : pendingLegacyPrecheckSnap;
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
    const [pendingPrimarySnap, pendingAliasSnap, pendingLegacySnap] = await Promise.all([
      tx.get(pendingRef),
      tx.get(pendingAliasRef),
      tx.get(pendingLegacyRef),
    ]);
    const pendingSnap = pendingPrimarySnap.exists
      ? pendingPrimarySnap
      : pendingAliasSnap.exists
        ? pendingAliasSnap
        : pendingLegacySnap;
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
    tx.delete(pendingLegacyRef);

    if (tenantUid && tenantUid !== pendingId) {
      tx.delete(db.collection(COLLECTIONS.PENDING_APPLICATION).doc(tenantUid));
      tx.delete(db.collection(COLLECTIONS.PENDING_APPLICATION_ALIAS).doc(tenantUid));
      tx.delete(db.collection(COLLECTIONS.PENDING_APPLICATION_LEGACY).doc(tenantUid));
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

    if (!pendingSnap || !pendingSnap.exists) {
      throw new HttpsError("not-found", "Pending application not found.");
    }

    const pendingData = pendingSnap.data() || {};
    const tenantUid = normalizeText(pendingData.uid || providedUid || pendingId, 160);
    const pendingEmail = normalizeEmail(pendingData.email || providedEmail);

    if (requireAuthDeletion && !pendingEmail) {
      throw new HttpsError(
        "failed-precondition",
        "Pending application email is required to delete authentication."
      );
    }

    let authDeleted = true;
    let authDeleteError = "";
    let authUidDeleted = "";

    if (requireAuthDeletion) {
      try {
        const userByEmail = await getAuth().getUserByEmail(pendingEmail);
        authUidDeleted = normalizeText(userByEmail?.uid, 160);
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

    const deleteIds = [...new Set([pendingId, providedUid, tenantUid, pendingSnap.id].filter(Boolean))];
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
      pendingId: pendingId || pendingSnap.id,
      authUidDeleted,
      authDeleted,
      adminUid: request.auth.uid,
    });

    return {
      ok: true,
      pendingId: pendingId || pendingSnap.id,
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
    const paymentCollections = ["payments", "managed_payments"];
    const tenantIdStringCandidates = toUniqueNonEmpty([providedTenantId, resolvedTenantId]);
    const tenantIdNumberCandidates = [normalizeNumeric(providedTenantId), normalizeNumeric(resolvedTenantId)].filter((n) => n !== null);
    for (const paymentCollection of paymentCollections) {
      await addQueryRefs(paymentCollection, "tenantEmail", toUniqueNonEmpty([resolvedEmail, providedEmail]));
      await addQueryRefs(paymentCollection, "tenantId", tenantIdStringCandidates);
      await addQueryRefs(paymentCollection, "tenantId", tenantIdNumberCandidates);
    }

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
