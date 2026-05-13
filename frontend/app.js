const cfg = window.SNAPSHARE_CONFIG;

const poolData = {
  UserPoolId: cfg.USER_POOL_ID,
  ClientId: cfg.USER_POOL_CLIENT_ID,
};
const userPool = new AmazonCognitoIdentity.CognitoUserPool(poolData);

let currentUser = null;
let currentEmail = null;
let currentName = null;
let idToken = null;
let userGroups = [];
let isAdmin = false;
let selectedFile = null;

// ---------- TOASTS ----------
function toast(message, type = "info", durationMs = 3500) {
  const host = document.getElementById("toastHost");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  host.appendChild(el);
  setTimeout(() => {
    el.style.transition = "opacity 0.2s, transform 0.2s";
    el.style.opacity = "0";
    el.style.transform = "translateX(20px)";
    setTimeout(() => el.remove(), 200);
  }, durationMs);
}

function setAuthMsg(msg, color = "#ef4444") {
  const el = document.getElementById("authMessage");
  el.style.color = color;
  el.textContent = msg;
}

// ---------- JWT DECODE (claims only, no verification) ----------
function decodeJwt(token) {
  try {
    const payload = token.split(".")[1];
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    return JSON.parse(decodeURIComponent(escape(json)));
  } catch (e) {
    return null;
  }
}

function loadRoleFromToken() {
  const claims = decodeJwt(idToken) || {};
  userGroups = claims["cognito:groups"] || [];
  isAdmin = userGroups.includes("admin");
  currentName = claims["name"] || null;
}

// ---------- TABS ----------
document.querySelectorAll(".tab").forEach((t) => {
  t.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((x) => x.classList.remove("active"));
    document.querySelectorAll(".authForm").forEach((x) => x.classList.remove("active"));
    t.classList.add("active");
    document.getElementById(t.dataset.tab + "Form").classList.add("active");
    setAuthMsg("");
  });
});

function showConfirmStep(email) {
  document.querySelectorAll(".authForm").forEach((x) => x.classList.remove("active"));
  document.getElementById("confirmForm").classList.add("active");
  document.getElementById("confirmEmail").value = email;
  document.getElementById("confirmEmailDisplay").textContent = email;
  setTimeout(() => document.getElementById("confirmCode").focus(), 50);
}

// ---------- SIGN UP ----------
document.getElementById("signupForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = document.getElementById("signupName").value.trim();
  const email = document.getElementById("signupEmail").value;
  const password = document.getElementById("signupPassword").value;
  if (!name) return setAuthMsg("Username is required");
  const attrs = [
    new AmazonCognitoIdentity.CognitoUserAttribute({ Name: "email", Value: email }),
    new AmazonCognitoIdentity.CognitoUserAttribute({ Name: "name", Value: name }),
  ];
  userPool.signUp(email, password, attrs, null, (err) => {
    if (err) return setAuthMsg(err.message || JSON.stringify(err));
    setAuthMsg("");
    showConfirmStep(email);
    toast("Check your email for the 6-digit code", "info", 5000);
  });
});

// ---------- CONFIRM ----------
document.getElementById("confirmForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const email = document.getElementById("confirmEmail").value;
  const code = document.getElementById("confirmCode").value;
  const user = new AmazonCognitoIdentity.CognitoUser({ Username: email, Pool: userPool });
  user.confirmRegistration(code, true, (err) => {
    if (err) return setAuthMsg(err.message || JSON.stringify(err));
    setAuthMsg("Account verified. You can now sign in.", "#22c55e");
    document.querySelector('.tab[data-tab="login"]').click();
    document.getElementById("loginEmail").value = email;
    setTimeout(() => document.getElementById("loginPassword").focus(), 50);
  });
});

document.getElementById("backToSignup").addEventListener("click", () => {
  setAuthMsg("");
  document.querySelector('.tab[data-tab="signup"]').click();
});

// ---------- LOGIN ----------
document.getElementById("loginForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const email = document.getElementById("loginEmail").value;
  const password = document.getElementById("loginPassword").value;
  const authDetails = new AmazonCognitoIdentity.AuthenticationDetails({
    Username: email,
    Password: password,
  });
  const user = new AmazonCognitoIdentity.CognitoUser({ Username: email, Pool: userPool });
  user.authenticateUser(authDetails, {
    onSuccess: (result) => {
      currentUser = user;
      currentEmail = email;
      idToken = result.getIdToken().getJwtToken();
      loadRoleFromToken();
      showApp();
      toast(`Signed in as ${email} (${isAdmin ? "admin" : "user"})`, "success");
    },
    onFailure: (err) => setAuthMsg(err.message || JSON.stringify(err)),
  });
});

// ---------- LOGOUT ----------
document.getElementById("logoutBtn").addEventListener("click", () => {
  if (currentUser) currentUser.signOut();
  currentUser = null;
  idToken = null;
  userGroups = [];
  isAdmin = false;
  document.getElementById("authSection").hidden = false;
  document.getElementById("appSection").hidden = true;
  document.getElementById("logoutBtn").hidden = true;
  document.getElementById("userEmail").textContent = "";
  toast("Signed out", "info");
});

function showApp() {
  document.getElementById("authSection").hidden = true;
  document.getElementById("appSection").hidden = false;
  document.getElementById("logoutBtn").hidden = false;
  const displayName = currentName || currentEmail;
  document.getElementById("userEmail").textContent = displayName;
  document.getElementById("avatar").textContent = ((currentName || currentEmail || "?")[0] || "?").toUpperCase();
  document.getElementById("userRoleLabel").textContent = isAdmin ? "Administrator" : "Viewer";

  // Upload is available to any signed-in user; admin-only sections remain gated
  document.getElementById("navUpload").hidden = false;
  document.querySelectorAll(".admin-only").forEach((el) => {
    el.hidden = !isAdmin;
  });

  // Verify with the server whether this session is effectively admin (the JWT
  // says admin but the request IP might not be allowlisted). This re-renders
  // the sidebar based on the server's truth.
  refreshEffectiveRole();

  loadFeed();
}

async function refreshEffectiveRole() {
  if (!idToken) return;
  try {
    const resp = await fetch(cfg.API_URL + "/me", {
      headers: { "Authorization": "Bearer " + idToken },
    });
    if (!resp.ok) return;
    const data = await resp.json();
    const effectiveAdmin = data.role === "admin";

    // If the JWT says admin but the IP is not allowed, downgrade the UI.
    if (data.isInAdminGroup && !data.adminIpAllowed) {
      isAdmin = false;
      document.querySelectorAll(".admin-only").forEach((el) => { el.hidden = true; });
      document.getElementById("userRoleLabel").textContent = "Admin (locked)";
      toast(`Admin features disabled — your IP ${data.yourIp || ""} is not on the authorized list.`, "error", 6000);
    } else {
      isAdmin = effectiveAdmin;
      document.querySelectorAll(".admin-only").forEach((el) => { el.hidden = !isAdmin; });
      document.getElementById("userRoleLabel").textContent = isAdmin ? "Administrator" : "Viewer";
    }

    // Store the resolved IP for display on the profile page
    window.__myIp = data.yourIp || "";
    window.__adminAllowedIps = data.adminAllowedIps || [];
  } catch (e) { /* ignore */ }
}

// Auto-login from stored session
(function tryAutoLogin() {
  const u = userPool.getCurrentUser();
  if (!u) return;
  u.getSession((err, session) => {
    if (err || !session.isValid()) return;
    currentUser = u;
    currentEmail = u.getUsername();
    idToken = session.getIdToken().getJwtToken();
    loadRoleFromToken();
    showApp();
  });
})();

// ---------- SIDEBAR NAV ----------
function setActiveNav(btnId) {
  document.querySelectorAll(".nav-item").forEach((n) => n.classList.remove("active"));
  const btn = document.getElementById(btnId);
  if (btn) btn.classList.add("active");
}

function hideAllPanels() {
  document.getElementById("uploadPanel").hidden = true;
  document.getElementById("searchPanel").hidden = true;
  document.getElementById("adminPanel").hidden = true;
  document.getElementById("dashboardPanel").hidden = true;
  document.getElementById("profilePanel").hidden = true;
  document.getElementById("activityPanel").hidden = true;
  document.getElementById("gallery").parentElement.hidden = false;
}

document.getElementById("navUpload").addEventListener("click", () => {
  if (!idToken) return;
  setActiveNav("navUpload");
  hideAllPanels();
  document.getElementById("uploadPanel").hidden = false;
  document.getElementById("galleryTitle").textContent = "Upload";
  document.getElementById("pageSub").textContent = "Drag and drop an image, or click to browse.";
});

document.getElementById("navSearch").addEventListener("click", () => {
  setActiveNav("navSearch");
  hideAllPanels();
  document.getElementById("searchPanel").hidden = false;
  document.getElementById("galleryTitle").textContent = "Search";
  document.getElementById("pageSub").textContent = "Find images by AI-generated tags.";
});

document.getElementById("feedBtn").addEventListener("click", () => {
  setActiveNav("feedBtn");
  hideAllPanels();
  if (idToken) document.getElementById("uploadPanel").hidden = false;
  document.getElementById("galleryTitle").textContent = "Public Feed";
  document.getElementById("pageSub").textContent = "Latest images shared across the platform.";
  loadFeed();
});

document.getElementById("navAdmin").addEventListener("click", () => {
  if (!isAdmin) return;
  setActiveNav("navAdmin");
  hideAllPanels();
  document.getElementById("adminPanel").hidden = false;
  document.getElementById("gallery").parentElement.hidden = true;
  document.getElementById("galleryTitle").textContent = "Manage Users";
  document.getElementById("pageSub").textContent = "Promote, disable, or delete user accounts.";
  loadAdminUsers();
});

document.getElementById("navDashboard").addEventListener("click", () => {
  if (!isAdmin) return;
  setActiveNav("navDashboard");
  hideAllPanels();
  document.getElementById("dashboardPanel").hidden = false;
  document.getElementById("gallery").parentElement.hidden = true;
  document.getElementById("galleryTitle").textContent = "Dashboard";
  document.getElementById("pageSub").textContent = "Platform health and activity overview.";
  loadDashboard();
});

document.getElementById("navProfile").addEventListener("click", () => {
  setActiveNav("navProfile");
  hideAllPanels();
  document.getElementById("profilePanel").hidden = false;
  document.getElementById("gallery").parentElement.hidden = true;
  document.getElementById("galleryTitle").textContent = "My Profile";
  document.getElementById("pageSub").textContent = "Your account, your uploads, and security settings.";
  loadProfile();
});

document.getElementById("navActivity").addEventListener("click", () => {
  if (!isAdmin) return;
  setActiveNav("navActivity");
  hideAllPanels();
  document.getElementById("activityPanel").hidden = false;
  document.getElementById("gallery").parentElement.hidden = true;
  document.getElementById("galleryTitle").textContent = "Activity Log";
  document.getElementById("pageSub").textContent = "Audit trail of all administrative actions.";
  loadActivity();
});

// ---------- DRAG & DROP ----------
const dropZone = document.getElementById("dropZone");
const fileInput = document.getElementById("fileInput");
const filePreview = document.getElementById("filePreview");

dropZone.addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", (e) => handleFile(e.target.files[0]));

["dragenter", "dragover"].forEach((ev) =>
  dropZone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropZone.classList.add("dragging");
  })
);
["dragleave", "drop"].forEach((ev) =>
  dropZone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropZone.classList.remove("dragging");
  })
);
dropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  const file = e.dataTransfer.files[0];
  if (file) handleFile(file);
});

function handleFile(file) {
  if (!file) return;
  if (!file.type.startsWith("image/")) {
    toast("Please choose an image file", "error");
    return;
  }
  selectedFile = file;
  const reader = new FileReader();
  reader.onload = (e) => {
    filePreview.hidden = false;
    filePreview.innerHTML = `
      <img src="${e.target.result}" alt="preview" />
      <div>
        <div style="font-weight:500">${escapeHtml(file.name)}</div>
        <div style="font-size:11px;color:var(--text-mute)">${(file.size / 1024).toFixed(1)} KB · ${file.type}</div>
      </div>`;
  };
  reader.readAsDataURL(file);
}

// ---------- UPLOAD ----------
document.getElementById("uploadBtn").addEventListener("click", async () => {
  if (!idToken) {
    toast("Please sign in to upload", "error");
    return;
  }

  const file = selectedFile || fileInput.files[0];
  const caption = document.getElementById("captionInput").value;
  const status = document.getElementById("uploadStatus");
  const btn = document.getElementById("uploadBtn");

  if (!file) {
    toast("Please choose a file first", "error");
    return;
  }

  btn.disabled = true;
  status.innerHTML = `<span class="spinner"></span> Requesting signed upload URL...`;

  try {
    const presignResp = await fetch(cfg.API_URL + "/presign", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + idToken,
      },
      body: JSON.stringify({
        filename: file.name,
        contentType: file.type || "image/jpeg",
        userId: currentEmail,
        caption,
      }),
    });
    if (!presignResp.ok) {
      const err = await presignResp.json().catch(() => ({}));
      throw new Error(err.error || "Presign failed: " + presignResp.status);
    }
    const presigned = await presignResp.json();
    const {
      uploadUrl, imageId,
      userId: signedUserId,
      userName: signedUserName,
      userEmail: signedUserEmail,
      caption: signedCaption,
    } = presigned;

    status.innerHTML = `<span class="spinner"></span> Uploading to S3...`;
    // IMPORTANT: send the EXACT metadata values that were used to sign the URL.
    // Any drift causes S3 to reject the PUT with a signature mismatch.
    const putResp = await fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": file.type || "image/jpeg",
        "x-amz-meta-userid": signedUserId,
        "x-amz-meta-imageid": imageId,
        "x-amz-meta-caption": signedCaption || "",
        "x-amz-meta-username": signedUserName || "",
        "x-amz-meta-useremail": signedUserEmail || "",
      },
      body: file,
    });
    if (!putResp.ok) throw new Error("S3 upload failed: " + putResp.status);

    status.innerHTML = `<span class="spinner"></span> Queued for AI tagging & moderation...`;
    toast("Uploaded — processing in background", "success");

    document.getElementById("captionInput").value = "";
    fileInput.value = "";
    selectedFile = null;
    filePreview.hidden = true;
    filePreview.innerHTML = "";

    setTimeout(() => {
      status.textContent = "";
      loadFeed();
    }, 6000);
  } catch (err) {
    status.textContent = "";
    toast("Upload failed: " + err.message, "error");
  } finally {
    btn.disabled = false;
  }
});

// ---------- FEED ----------
async function loadFeed() {
  document.getElementById("galleryTitle").textContent = "Public Feed";
  document.getElementById("pageSub").textContent = "Latest images shared across the platform.";
  try {
    const resp = await fetch(cfg.API_URL + "/feed");
    const data = await resp.json();
    renderGallery(data.items || []);
  } catch (err) {
    toast("Failed to load feed: " + err.message, "error");
  }
}

// ---------- SEARCH ----------
document.getElementById("searchBtn").addEventListener("click", () => doSearch());
document.getElementById("searchInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") doSearch();
});
document.querySelectorAll(".tag-suggest").forEach((el) => {
  el.addEventListener("click", () => {
    document.getElementById("searchInput").value = el.dataset.tag;
    doSearch();
  });
});

async function doSearch() {
  const tag = document.getElementById("searchInput").value.trim();
  if (!tag) return;
  document.getElementById("galleryTitle").textContent = `Tag: "${tag}"`;
  document.getElementById("pageSub").textContent = "Results matched by Rekognition labels.";
  try {
    const resp = await fetch(cfg.API_URL + "/search?tag=" + encodeURIComponent(tag));
    const data = await resp.json();
    renderGallery(data.items || []);
  } catch (err) {
    toast("Search failed: " + err.message, "error");
  }
}

// ---------- ADMIN ----------
async function loadAdminUsers() {
  if (!isAdmin) return;
  const wrap = document.getElementById("adminUsersWrap");
  wrap.innerHTML = `<div class="empty-state" style="padding:24px"><p><span class="spinner"></span> Loading users...</p></div>`;
  try {
    const resp = await fetch(cfg.API_URL + "/admin/users", {
      headers: { "Authorization": "Bearer " + idToken },
    });
    if (resp.status === 403) {
      wrap.innerHTML = `<div class="empty-state" style="padding:24px"><p>Access denied. Admin role required.</p></div>`;
      return;
    }
    const data = await resp.json();
    renderAdminUsers(data.users || []);
  } catch (err) {
    wrap.innerHTML = `<div class="empty-state" style="padding:24px"><p>Failed to load: ${escapeHtml(err.message)}</p></div>`;
  }
}

function renderAdminUsers(users) {
  const wrap = document.getElementById("adminUsersWrap");
  if (!users.length) {
    wrap.innerHTML = `<div class="empty-state" style="padding:24px"><p>No users found.</p></div>`;
    return;
  }

  document.getElementById("statCount").textContent = users.length;

  wrap.innerHTML = `
    <table class="admin-table">
      <thead>
        <tr>
          <th>User</th>
          <th>Status</th>
          <th>Role</th>
          <th>Created</th>
          <th>Images</th>
          <th>Recent uploads</th>
        </tr>
      </thead>
      <tbody>
        ${users.map((u) => {
          const role = u.groups.includes("admin") ? "admin" : (u.groups[0] || "user");
          const created = u.createdAt ? new Date(u.createdAt).toLocaleDateString() : "—";
          const thumbs = (u.recentImages || []).map((img) => `
            <img class="mini-thumb" src="${img.urls.thumb || img.urls.medium || ''}" alt="" title="${escapeHtml(img.caption || '')}" />
          `).join("");
          const displayName = u.name || u.email;
          const initial = ((u.name || u.email || '?')[0] || '?').toUpperCase();
          return `
            <tr>
              <td>
                <div class="cell-user">
                  <div class="avatar small">${escapeHtml(initial)}</div>
                  <div>
                    <div class="user-email-strong">${escapeHtml(displayName)}</div>
                    <div class="user-sub">${escapeHtml(u.email)}</div>
                  </div>
                </div>
              </td>
              <td><span class="status-pill ${u.status === 'CONFIRMED' ? 'ok' : 'pending'}">${escapeHtml(u.status)}</span></td>
              <td><span class="role-pill ${role}">${escapeHtml(role)}</span></td>
              <td class="dim">${created}</td>
              <td class="num">${u.imageCount}</td>
              <td><div class="thumb-row">${thumbs || '<span class="dim">—</span>'}</div></td>
            </tr>
          `;
        }).join("")}
      </tbody>
    </table>
  `;
}

// ---------- RENDER ----------
function renderGallery(items) {
  const gallery = document.getElementById("gallery");
  const empty = document.getElementById("emptyState");
  document.getElementById("statCount").textContent = items.length;

  if (!items.length) {
    gallery.innerHTML = "";
    empty.hidden = false;
    return;
  }
  empty.hidden = true;

  gallery.innerHTML = items.map((it) => {
    const caption = it.caption || "";
    const captionHtml = caption
      ? `<p class="caption">${escapeHtml(caption)}</p>`
      : `<p class="caption empty">No caption</p>`;
    return `
      <div class="card">
        <img src="${it.urls.medium || it.urls.thumb}" alt="${escapeHtml(caption)}" loading="lazy" />
        <div class="meta">
          ${captionHtml}
          <div class="tags">
            ${(it.tags || []).slice(0, 5).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("")}
          </div>
          <div class="card-engagement">
            <span title="Likes">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
              ${it.likeCount || 0}
            </span>
            <span title="Comments">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
              ${it.commentCount || 0}
            </span>
          </div>
        </div>
      </div>
    `;
  }).join("");
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

// ============================================================
//  DASHBOARD
// ============================================================
async function loadDashboard() {
  if (!isAdmin) return;
  try {
    const resp = await fetch(cfg.API_URL + "/stats", {
      headers: { "Authorization": "Bearer " + idToken },
    });
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    const data = await resp.json();

    document.getElementById("kpiUsers").textContent = data.users.total;
    document.getElementById("kpiUsersSub").textContent = `${data.users.confirmed} confirmed`;
    document.getElementById("kpiAdmins").textContent = data.users.admins;
    document.getElementById("kpiImages").textContent = data.images.total;
    document.getElementById("kpiTags").textContent = data.images.uniqueTags;

    renderBarList("topTagsList", data.topTags, (it) => ({
      label: it.tag, count: it.count,
    }));
    renderBarList("topUploadersList", data.topUploaders, (it) => ({
      label: it.label || it.userName || it.userEmail || it.userId, count: it.count,
    }));

    const grid = document.getElementById("recentUploadsGrid");
    grid.innerHTML = (data.recentUploads || []).map((it) => `
      <div class="card" data-image='${encodeURIComponent(JSON.stringify(it))}'>
        <img src="${it.urls.medium || it.urls.thumb || ''}" alt="" loading="lazy" />
        <div class="meta">
          <p class="caption ${it.caption ? '' : 'empty'}">${escapeHtml(it.caption || 'No caption')}</p>
          <div class="tags">
            ${(it.tags || []).slice(0, 3).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("")}
          </div>
        </div>
      </div>
    `).join("");
    grid.querySelectorAll(".card").forEach(attachModalOpen);
  } catch (err) {
    toast("Failed to load dashboard: " + err.message, "error");
  }
}

function renderBarList(elId, items, mapper) {
  const el = document.getElementById(elId);
  if (!items || !items.length) {
    el.innerHTML = `<div style="color:var(--text-mute);font-size:13px;padding:6px">No data yet.</div>`;
    return;
  }
  const max = Math.max(...items.map((it) => mapper(it).count));
  el.innerHTML = items.map((it) => {
    const m = mapper(it);
    const pct = max ? Math.round((m.count / max) * 100) : 0;
    return `
      <div class="bar-row">
        <div class="bar-label" title="${escapeHtml(m.label)}">${escapeHtml(m.label)}</div>
        <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
        <div class="bar-count">${m.count}</div>
      </div>
    `;
  }).join("");
}

// ============================================================
//  IMAGE DETAIL MODAL
// ============================================================
const imageModal = document.getElementById("imageModal");
imageModal.querySelectorAll("[data-close]").forEach((el) => {
  el.addEventListener("click", () => closeImageModal());
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeImageModal();
    closeConfirm();
  }
});

let modalImageData = null;

function openImageModal(item) {
  modalImageData = item;
  document.getElementById("modalImage").src = item.urls.large || item.urls.medium || item.urls.thumb || "";
  document.getElementById("modalCaption").textContent = item.caption || "—";
  const uploaderLabel = item.userName || item.userEmail || item.userId || "—";
  document.getElementById("modalUploader").textContent = uploaderLabel;
  document.getElementById("modalCreatedAt").textContent = item.createdAt
    ? new Date(item.createdAt).toLocaleString()
    : "—";
  const tags = document.getElementById("modalTags");
  tags.innerHTML = (item.tags || []).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("");
  const dl = document.getElementById("modalDownload");
  dl.href = item.urls.large || item.urls.medium || item.urls.thumb || "#";
  dl.setAttribute("download", `${item.imageId || "image"}.jpg`);

  const delBtn = document.getElementById("modalDelete");
  delBtn.hidden = !isAdmin;

  imageModal.hidden = false;
  document.body.style.overflow = "hidden";
}

function closeImageModal() {
  imageModal.hidden = true;
  document.body.style.overflow = "";
  modalImageData = null;
}

document.getElementById("modalDelete").addEventListener("click", () => {
  if (!isAdmin || !modalImageData) return;
  const img = modalImageData;
  confirmAction({
    title: "Delete this image?",
    body: "The image and all its metadata will be permanently removed from S3 and DynamoDB.",
    onConfirm: async () => {
      try {
        const resp = await fetch(cfg.API_URL + `/admin/images/${encodeURIComponent(img.imageId)}`, {
          method: "DELETE",
          headers: { "Authorization": "Bearer " + idToken },
        });
        if (!resp.ok) throw new Error("HTTP " + resp.status);
        toast("Image deleted", "success");
        closeImageModal();
        loadFeed();
      } catch (err) {
        toast("Delete failed: " + err.message, "error");
      }
    },
  });
});

function attachModalOpen(cardEl) {
  cardEl.style.cursor = "pointer";
  cardEl.addEventListener("click", () => {
    try {
      const item = JSON.parse(decodeURIComponent(cardEl.dataset.image));
      openImageModal(item);
    } catch (e) {
      console.error(e);
    }
  });
}

// Patch the existing gallery renderer to attach modal handlers
const _origRenderGallery = renderGallery;
renderGallery = function (items) {
  _origRenderGallery(items);
  document.querySelectorAll("#gallery .card").forEach((card, i) => {
    card.dataset.image = encodeURIComponent(JSON.stringify(items[i]));
    attachModalOpen(card);
  });
};

// ============================================================
//  CONFIRM MODAL
// ============================================================
const confirmModalEl = document.getElementById("confirmModal");
confirmModalEl.querySelectorAll("[data-close-confirm]").forEach((el) => {
  el.addEventListener("click", () => closeConfirm());
});

let pendingConfirm = null;
function confirmAction({ title, body, onConfirm }) {
  document.getElementById("confirmTitle").textContent = title;
  document.getElementById("confirmBody").textContent = body;
  pendingConfirm = onConfirm;
  confirmModalEl.hidden = false;
}
function closeConfirm() {
  confirmModalEl.hidden = true;
  pendingConfirm = null;
}
document.getElementById("confirmOk").addEventListener("click", () => {
  const fn = pendingConfirm;
  closeConfirm();
  if (fn) fn();
});

// ============================================================
//  ADMIN USER ACTIONS
// ============================================================
async function callAdminAction(path, method = "POST", body = null) {
  const opts = {
    method,
    headers: { "Authorization": "Bearer " + idToken, "Content-Type": "application/json" },
  };
  if (body) opts.body = JSON.stringify(body);
  const resp = await fetch(cfg.API_URL + path, opts);
  if (!resp.ok) {
    const e = await resp.json().catch(() => ({}));
    throw new Error(e.error || ("HTTP " + resp.status));
  }
  return resp.json().catch(() => ({}));
}

async function actChangeRole(username, action) {
  try {
    await callAdminAction(`/admin/users/${encodeURIComponent(username)}/role`, "POST", { action });
    toast(action === "promote" ? "User promoted to admin" : "User demoted to viewer", "success");
    loadAdminUsers();
  } catch (err) { toast(err.message, "error"); }
}

async function actChangeStatus(username, action) {
  try {
    await callAdminAction(`/admin/users/${encodeURIComponent(username)}/status`, "POST", { action });
    toast(action === "enable" ? "User enabled" : "User disabled", "success");
    loadAdminUsers();
  } catch (err) { toast(err.message, "error"); }
}

function actDeleteUser(username, email) {
  confirmAction({
    title: `Delete ${email}?`,
    body: "This permanently removes the account from Cognito. The user's uploaded images will remain.",
    onConfirm: async () => {
      try {
        await callAdminAction(`/admin/users/${encodeURIComponent(username)}`, "DELETE");
        toast("User deleted", "success");
        loadAdminUsers();
      } catch (err) { toast(err.message, "error"); }
    },
  });
}

// Patch the admin user table renderer to include action buttons
const _origRenderAdminUsers = renderAdminUsers;
renderAdminUsers = function (users) {
  _origRenderAdminUsers(users);
  const tbody = document.querySelector("#adminUsersWrap .admin-table tbody");
  if (!tbody) return;
  Array.from(tbody.rows).forEach((tr, i) => {
    const u = users[i];
    if (!u) return;
    const isUserAdmin = u.groups.includes("admin");
    const isEnabled = u.enabled !== false;
    const actionsCell = document.createElement("td");
    actionsCell.innerHTML = `
      <div class="row-actions">
        <button class="icon-btn ${isUserAdmin ? 'warn' : 'success'}" title="${isUserAdmin ? 'Demote to viewer' : 'Promote to admin'}" data-act="role" data-action="${isUserAdmin ? 'demote' : 'promote'}">
          ${isUserAdmin
            ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>'
            : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>'}
        </button>
        <button class="icon-btn ${isEnabled ? 'warn' : 'success'}" title="${isEnabled ? 'Disable account' : 'Enable account'}" data-act="status" data-action="${isEnabled ? 'disable' : 'enable'}">
          ${isEnabled
            ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>'
            : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'}
        </button>
        <button class="icon-btn danger" title="Delete user" data-act="delete">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-2 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/></svg>
        </button>
      </div>
    `;
    tr.appendChild(actionsCell);

    actionsCell.querySelector('[data-act="role"]').addEventListener("click", (e) => {
      e.stopPropagation();
      const a = e.currentTarget.dataset.action;
      actChangeRole(u.username, a);
    });
    actionsCell.querySelector('[data-act="status"]').addEventListener("click", (e) => {
      e.stopPropagation();
      const a = e.currentTarget.dataset.action;
      actChangeStatus(u.username, a);
    });
    actionsCell.querySelector('[data-act="delete"]').addEventListener("click", (e) => {
      e.stopPropagation();
      actDeleteUser(u.username, u.email);
    });
  });

  // Add Actions column header if not present
  const thead = document.querySelector("#adminUsersWrap .admin-table thead tr");
  if (thead && !thead.querySelector(".actions-th")) {
    const th = document.createElement("th");
    th.textContent = "Actions";
    th.className = "actions-th";
    thead.appendChild(th);
  }
};

// ============================================================
//  LIKES (in image modal)
// ============================================================
async function toggleLike() {
  if (!modalImageData || !idToken) return;
  try {
    const resp = await fetch(cfg.API_URL + `/images/${encodeURIComponent(modalImageData.imageId)}/like`, {
      method: "POST",
      headers: { "Authorization": "Bearer " + idToken },
    });
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    const data = await resp.json();
    document.getElementById("modalLikeCount").textContent = data.likeCount;
    const btn = document.getElementById("modalLikeBtn");
    btn.classList.toggle("liked", !!data.liked);
  } catch (err) {
    toast("Like failed: " + err.message, "error");
  }
}
document.getElementById("modalLikeBtn").addEventListener("click", toggleLike);

// ============================================================
//  COMMENTS (in image modal)
// ============================================================
async function loadComments(imageId) {
  const list = document.getElementById("modalComments");
  list.innerHTML = `<div class="comment-empty">Loading...</div>`;
  try {
    const resp = await fetch(cfg.API_URL + `/images/${encodeURIComponent(imageId)}/comments`);
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    const data = await resp.json();
    renderComments(data.items || []);
    document.getElementById("modalCommentCount").textContent = data.count || 0;
  } catch (err) {
    list.innerHTML = `<div class="comment-empty">Failed to load comments.</div>`;
  }
}

function renderComments(items) {
  const list = document.getElementById("modalComments");
  if (!items.length) {
    list.innerHTML = `<div class="comment-empty">No comments yet. Be the first.</div>`;
    return;
  }
  list.innerHTML = items.map((c) => `
    <div class="comment-item">
      <div class="comment-head">
        <span class="comment-author">${escapeHtml(c.userName || c.userId || "anonymous")}</span>
        <span class="comment-time">${new Date(c.createdAt).toLocaleString()}</span>
      </div>
      <div class="comment-text">${escapeHtml(c.text)}</div>
    </div>
  `).join("");
}

document.getElementById("commentForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!modalImageData || !idToken) return;
  const input = document.getElementById("commentInput");
  const text = input.value.trim();
  if (!text) return;
  try {
    const resp = await fetch(cfg.API_URL + `/images/${encodeURIComponent(modalImageData.imageId)}/comments`, {
      method: "POST",
      headers: { "Authorization": "Bearer " + idToken, "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    input.value = "";
    loadComments(modalImageData.imageId);
  } catch (err) {
    toast("Comment failed: " + err.message, "error");
  }
});

// Patch openImageModal to also load comments + like state
const _origOpenImageModal = openImageModal;
openImageModal = function (item) {
  _origOpenImageModal(item);
  document.getElementById("modalLikeBtn").classList.remove("liked");
  document.getElementById("modalLikeCount").textContent = item.likeCount || 0;
  document.getElementById("modalCommentCount").textContent = item.commentCount || 0;
  loadComments(item.imageId);
};

// ============================================================
//  MY PROFILE
// ============================================================
async function loadProfile() {
  try {
    const resp = await fetch(cfg.API_URL + "/me", {
      headers: { "Authorization": "Bearer " + idToken },
    });
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    const data = await resp.json();

    const display = data.name || data.email;
    document.getElementById("profileName").textContent = display;
    document.getElementById("profileEmail").textContent = data.email;
    document.getElementById("profileAvatar").textContent = (display || "?")[0].toUpperCase();

    const role = data.role;
    const rolePill = document.getElementById("profileRolePill");
    rolePill.textContent = role;
    rolePill.className = `role-pill ${role}`;

    document.getElementById("profileUploadCount").textContent = data.uploadCount || 0;
    document.getElementById("profileUploadsBadge").textContent = `${data.uploadCount || 0} item${data.uploadCount === 1 ? '' : 's'}`;

    // Show network / admin lock context
    const subEl = document.getElementById("profileEmail");
    let ipLine = `Your IP: ${data.yourIp || "unknown"}`;
    if (data.isInAdminGroup && !data.adminIpAllowed) {
      ipLine += " · Admin locked from this network";
    }
    subEl.innerHTML = `${escapeHtml(data.email || "")}<br><span style="font-size:11px;color:var(--text-mute);font-family:'JetBrains Mono',monospace">${escapeHtml(ipLine)}</span>`;

    const grid = document.getElementById("profileUploadsGrid");
    const empty = document.getElementById("profileEmptyMsg");
    const ups = data.recentUploads || [];
    if (!ups.length) {
      grid.innerHTML = "";
      empty.hidden = false;
    } else {
      empty.hidden = true;
      grid.innerHTML = ups.map((it) => `
        <div class="card" data-image='${encodeURIComponent(JSON.stringify(it))}'>
          <img src="${it.urls.medium || it.urls.thumb || ''}" alt="" loading="lazy" />
          <div class="meta">
            <p class="caption ${it.caption ? '' : 'empty'}">${escapeHtml(it.caption || 'No caption')}</p>
            <div class="tags">
              ${(it.tags || []).slice(0, 3).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("")}
            </div>
          </div>
        </div>
      `).join("");
      grid.querySelectorAll(".card").forEach(attachModalOpen);
    }
  } catch (err) {
    toast("Profile load failed: " + err.message, "error");
  }
}

// Password change
document.getElementById("passwordForm").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!currentUser) return;
  const cur = document.getElementById("pwdCurrent").value;
  const next = document.getElementById("pwdNew").value;
  const status = document.getElementById("pwdStatus");
  status.textContent = "Updating...";
  currentUser.changePassword(cur, next, (err) => {
    if (err) {
      status.textContent = "";
      toast(err.message || "Password change failed", "error");
      return;
    }
    status.textContent = "";
    toast("Password changed successfully", "success");
    document.getElementById("pwdCurrent").value = "";
    document.getElementById("pwdNew").value = "";
  });
});

// ============================================================
//  ACTIVITY LOG (admin)
// ============================================================
async function loadActivity() {
  if (!isAdmin) return;
  const list = document.getElementById("activityList");
  list.innerHTML = `<div class="empty-state" style="padding:20px"><p><span class="spinner"></span> Loading...</p></div>`;
  try {
    const resp = await fetch(cfg.API_URL + "/admin/activity", {
      headers: { "Authorization": "Bearer " + idToken },
    });
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    const data = await resp.json();
    renderActivity(data.items || []);
  } catch (err) {
    list.innerHTML = `<div class="empty-state" style="padding:20px"><p>Failed to load activity log.</p></div>`;
  }
}

function activityIconClass(action) {
  if (action.includes("role") || action.includes("promote") || action.includes("demote")) return "role";
  if (action.includes("status") || action.includes("disable") || action.includes("enable")) return "status";
  if (action.includes("delete")) return "delete";
  if (action.includes("create")) return "create";
  return "role";
}

function activityIconSvg(action) {
  if (action.includes("promote")) return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>';
  if (action.includes("demote")) return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
  if (action.includes("disable")) return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>';
  if (action.includes("enable")) return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
  if (action.includes("delete")) return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-2 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L5 6"/></svg>';
  if (action.includes("create")) return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>';
  return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/></svg>';
}

function renderActivity(items) {
  const list = document.getElementById("activityList");
  if (!items.length) {
    list.innerHTML = `<div class="empty-state" style="padding:30px"><p>No activity yet. Admin actions will be logged here.</p></div>`;
    return;
  }
  list.innerHTML = items.map((a) => {
    const icon = activityIconClass(a.action);
    const time = new Date(a.createdAt).toLocaleString();
    return `
      <div class="activity-item">
        <div class="activity-icon ${icon}">${activityIconSvg(a.action)}</div>
        <div class="activity-body">
          <div class="activity-action">${escapeHtml(a.action.replace(/_/g, " "))}</div>
          <div class="activity-meta">
            ${escapeHtml(a.actor)} → ${escapeHtml(a.target)}
            ${a.details ? " · " + escapeHtml(a.details) : ""}
          </div>
        </div>
        <div class="activity-time">${time}</div>
      </div>
    `;
  }).join("");
}

// ============================================================
//  ADMIN: CREATE USER MODAL
// ============================================================
const createUserModal = document.getElementById("createUserModal");
document.getElementById("openCreateUser").addEventListener("click", () => {
  document.getElementById("createUserStatus").textContent = "";
  createUserModal.hidden = false;
});
createUserModal.querySelectorAll("[data-close-create]").forEach((el) => {
  el.addEventListener("click", () => { createUserModal.hidden = true; });
});

document.getElementById("createUserForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = document.getElementById("newUserName").value.trim();
  const email = document.getElementById("newUserEmail").value.trim();
  const role = document.getElementById("newUserRole").value;
  const status = document.getElementById("createUserStatus");
  status.innerHTML = `<span class="spinner"></span> Creating user...`;
  try {
    const resp = await fetch(cfg.API_URL + "/admin/users", {
      method: "POST",
      headers: { "Authorization": "Bearer " + idToken, "Content-Type": "application/json" },
      body: JSON.stringify({ name, email, role }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || "HTTP " + resp.status);
    status.textContent = "";
    toast(`User created · temp password emailed to ${email}`, "success", 6000);
    createUserModal.hidden = true;
    document.getElementById("createUserForm").reset();
    loadAdminUsers();
  } catch (err) {
    status.textContent = "";
    toast("Create user failed: " + err.message, "error");
  }
});

// ============================================================
//  NOTIFICATIONS BELL
// ============================================================
let notifLatestTs = 0;
const bellBtn = document.getElementById("bellBtn");
const notifPanel = document.getElementById("notifPanel");
const bellBadge = document.getElementById("bellBadge");

bellBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  notifPanel.hidden = !notifPanel.hidden;
  if (!notifPanel.hidden) markNotifsRead();
});
document.getElementById("notifClose").addEventListener("click", () => { notifPanel.hidden = true; });
document.addEventListener("click", (e) => {
  if (!notifPanel.hidden && !notifPanel.contains(e.target) && e.target !== bellBtn) {
    notifPanel.hidden = true;
  }
});

async function refreshNotifs() {
  if (!idToken) return;
  try {
    const resp = await fetch(cfg.API_URL + "/feed?limit=10");
    const data = await resp.json();
    const items = data.items || [];
    renderNotifs(items);

    const lastRead = parseInt(localStorage.getItem("notifLastRead") || "0", 10);
    const unread = items.filter((it) => it.createdAt > lastRead).length;
    if (unread > 0) {
      bellBadge.hidden = false;
      bellBadge.textContent = unread > 9 ? "9+" : String(unread);
    } else {
      bellBadge.hidden = true;
    }
  } catch (e) { /* ignore */ }
}

function markNotifsRead() {
  const items = document.querySelectorAll("#notifList .notif-item");
  if (items.length) {
    localStorage.setItem("notifLastRead", String(Date.now()));
  }
  bellBadge.hidden = true;
}

function renderNotifs(items) {
  const list = document.getElementById("notifList");
  if (!items.length) {
    list.innerHTML = `<div class="notif-empty">No recent activity.</div>`;
    return;
  }
  list.innerHTML = items.slice(0, 8).map((it) => {
    const who = it.userName || it.userEmail || it.userId || "someone";
    return `
    <div class="notif-item" data-image='${encodeURIComponent(JSON.stringify(it))}'>
      <img src="${it.urls.thumb || it.urls.medium || ''}" alt="" />
      <div class="notif-text">
        <strong>${escapeHtml(who)}</strong>
        uploaded ${it.caption ? `"${escapeHtml(it.caption.slice(0, 30))}"` : "an image"}
        <div class="time">${timeAgo(it.createdAt)}</div>
      </div>
    </div>
  `; }).join("");
  list.querySelectorAll(".notif-item").forEach((el) => {
    el.addEventListener("click", () => {
      try {
        const item = JSON.parse(decodeURIComponent(el.dataset.image));
        openImageModal(item);
        notifPanel.hidden = true;
      } catch (e) { console.error(e); }
    });
  });
}

function timeAgo(ts) {
  const diff = Date.now() - ts;
  const s = Math.floor(diff / 1000);
  if (s < 60) return s + "s ago";
  const m = Math.floor(s / 60);
  if (m < 60) return m + "m ago";
  const h = Math.floor(m / 60);
  if (h < 24) return h + "h ago";
  const d = Math.floor(h / 24);
  return d + "d ago";
}

// Auto-refresh notifs every 30s
setInterval(() => { if (idToken) refreshNotifs(); }, 30000);

// Initial fetch after login
const _origShowApp = showApp;
showApp = function () {
  _origShowApp();
  refreshNotifs();
};
