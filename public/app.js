const $ = s => document.querySelector(s);
const money = n => "₹" + Number(n || 0).toFixed(2);
let currentUser = null, products = [], cart = JSON.parse(localStorage.getItem("fb_cart") || "[]");
let selectedCategory = "all", catalogQuery = "";
let buyerArrivalPollTimer = null;
const icons = ["🥕","🌾","🍅","🥬","🍎","🥛","🌽","🥔"];

function playAlertChime(){
  try{
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if(!Ctx) return;
    const ctx = new Ctx();
    [660, 880].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.08, ctx.currentTime + i * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.14 + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.14);
      osc.stop(ctx.currentTime + i * 0.14 + 0.26);
    });
  }catch{}
}

function getSeenArrivals(){
  try{ return new Set(JSON.parse(localStorage.getItem("fb_buyer_arrived_alerts") || "[]")); }
  catch{ return new Set(); }
}
function markArrivalSeen(key){
  const set = getSeenArrivals();
  set.add(key);
  localStorage.setItem("fb_buyer_arrived_alerts", JSON.stringify([...set].slice(-50)));
}
function triggerBuyerArrivalAlert(o){
  const orderId = o.id || o.order_id;
  const arrivedAt = o.arrived_at || o.timestamps?.arrived_at;
  if(!arrivedAt) return;
  const key = `${orderId}:${arrivedAt}`;
  if(getSeenArrivals().has(key)) return;
  markArrivalSeen(key);
  playAlertChime();
  const capName = o.driver_name || o.captain?.name || "Your FarmBridge Captain";
  const capMobile = o.driver_mobile || o.captain?.mobile || "";
  const capVeh = o.vehicle_details || (o.captain?.vehicle_type ? `${o.captain.vehicle_type.toUpperCase()}${o.captain.vehicle_number ? " (" + o.captain.vehicle_number + ")" : ""}` : "");
  toast(`Captain arrived for Order ${o.order_number}!`);
  if("Notification" in window && Notification.permission === "granted"){
    try{ new Notification(`Captain Arrived · ${o.order_number}`, { body: `${capName} has arrived at your delivery location.` }); }catch{}
  }
  openModal(`
    <div class="arrival-alert-banner" style="margin-top:0;">📍 Captain Has Arrived at Your Location!</div>
    <h2>Order ${escapeHtml(o.order_number)}</h2>
    <p><b>${escapeHtml(capName)}</b> has arrived at your delivery address. Please collect your produce order.</p>
    ${capVeh ? `<div class="cart-line"><span>Vehicle</span><b>${escapeHtml(capVeh)}</b></div>` : ""}
    ${capMobile ? `<div class="cart-line"><span>Captain Mobile</span><b>${escapeHtml(capMobile)}</b></div>` : ""}
    <div style="display:flex;gap:10px;margin-top:16px;flex-wrap:wrap;">
      <button type="button" class="btn btn-outline" id="arrivalMapBtn">View Live Map</button>
      <button type="button" class="btn btn-primary" style="flex:1;" id="arrivalOkBtn">OK, Got It</button>
    </div>
  `);
  $("#arrivalOkBtn").onclick = closeModal;
  $("#arrivalMapBtn").onclick = () => { closeModal(); viewOrderMap(orderId); };
}

function startBuyerArrivalMonitor(){
  if(buyerArrivalPollTimer){ clearInterval(buyerArrivalPollTimer); buyerArrivalPollTimer = null; }
  if(!currentUser || currentUser.role !== "buyer") return;
  const check = async () => {
    if(!currentUser || currentUser.role !== "buyer") return;
    try{
      const orders = await api("/orders/mine");
      for(const o of orders){
        if(o.arrived_at && !["delivered", "cancelled"].includes(o.status)){
          triggerBuyerArrivalAlert(o);
        }
      }
    }catch{}
  };
  check();
  buyerArrivalPollTimer = setInterval(check, 6000);
}
function stopBuyerArrivalMonitor(){
  if(buyerArrivalPollTimer){ clearInterval(buyerArrivalPollTimer); buyerArrivalPollTimer = null; }
}

function getTheme(){
  const saved = localStorage.getItem("fb_theme");
  if(saved === "dark" || saved === "light") return saved;
  return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
}
function applyTheme(theme){
  const next = theme === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem("fb_theme", next);
  const btn = $("#themeToggleBtn");
  if(btn){
    btn.textContent = next === "dark" ? "☀️ Light" : "🌙 Dark";
    btn.setAttribute("aria-pressed", String(next === "dark"));
  }
}
function initThemeToggle(){
  applyTheme(getTheme());
  const btn = $("#themeToggleBtn");
  if(btn) btn.onclick = () => applyTheme(getTheme() === "dark" ? "light" : "dark");
}

async function api(url, options={}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !(options.body instanceof FormData) && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  const res = await fetch("/api"+url,{credentials:"same-origin",...options,headers});
  const data = await res.json().catch(()=>({}));
  if(!res.ok) throw new Error(data.message || "Something went wrong.");
  return data;
}

function toast(msg){
  const root = $("#toastRoot");
  if (!root) { alert(msg); return; }
  const item = document.createElement("div");
  item.className = "toast-item";
  item.textContent = msg;
  root.appendChild(item);
  setTimeout(() => { item.remove(); }, 3800);
}

let trackingPollTimer = null;
let trackingMapState = null;

function closeModal(){
  if(trackingPollTimer){ clearInterval(trackingPollTimer); trackingPollTimer = null; }
  if(trackingMapState && trackingMapState.map){ trackingMapState.map.remove(); trackingMapState = null; }
  $("#modalRoot").innerHTML="";
}
function openModal(html, wide=false){
  if(trackingPollTimer){ clearInterval(trackingPollTimer); trackingPollTimer = null; }
  if(trackingMapState && trackingMapState.map){ trackingMapState.map.remove(); trackingMapState = null; }
  $("#modalRoot").innerHTML=`<div class="modal-backdrop" id="backdrop"><div class="modal ${wide?"modal-wide":""}"><button class="close" id="closeModal">×</button>${html}</div></div>`;
  $("#closeModal").onclick=closeModal;
  $("#backdrop").onclick=e=>{if(e.target.id==="backdrop")closeModal();};
}

function renderNav(){
 const nav=$("#navActions"); if(!nav) return;
 if(!currentUser || currentUser.role==="captain"){
   nav.innerHTML='<button class="btn btn-admin" id="adminNav">Admin</button><button class="btn btn-captain" id="captainNav">Captain</button><button class="btn btn-light" id="loginNav">Log in</button><button class="btn btn-primary" id="registerNav">Create account</button>';
   $("#adminNav").onclick=()=>openAdminLoginModal();
   $("#captainNav").onclick=()=>{window.location.href="/captain";};
   $("#loginNav").onclick=()=>renderAuthPage("login");
   $("#registerNav").onclick=()=>renderAuthPage("register");
   return;
 }
 const isAdmin=currentUser.role==="admin";
 nav.innerHTML=`${isAdmin?'<button class="btn btn-admin" id="adminConsoleNav">Admin Console</button>':'<button class="btn btn-admin" id="adminNav">Admin</button>'}<button class="btn btn-captain" id="captainNav">Captain</button><div class="profile-wrap"><button class="btn btn-light" id="profileToggle">${escapeHtml(currentUser.owner_name || currentUser.username)} ▾</button><div class="profile-menu" id="profileMenu" hidden><strong>${escapeHtml(currentUser.farm_name || (isAdmin?"Platform Admin":"My account"))}</strong><small>${escapeHtml(currentUser.role)} · ${escapeHtml(currentUser.username)}</small><button id="profileView">View profile</button><button id="profileDashboard">Dashboard</button>${isAdmin?'<button id="switchAdminBtn">Switch Admin</button>':""}<button id="profileLogout">Log out</button></div></div>`;
 if(isAdmin) $("#adminConsoleNav").onclick=()=>{renderDashboard();window.scrollTo({top:0,behavior:"smooth"});};
 else $("#adminNav").onclick=()=>openAdminLoginModal();
 $("#captainNav").onclick=()=>{window.location.href="/captain";};
 $("#profileToggle").onclick=()=>{const menu=$("#profileMenu");menu.hidden=!menu.hidden;};
 $("#profileView").onclick=()=>openModal(`<h2>My profile</h2><div class="cart-line"><span>Owner</span><b>${escapeHtml(currentUser.owner_name)}</b></div><div class="cart-line"><span>Farm / business</span><b>${escapeHtml(currentUser.farm_name || (isAdmin?"FarmBridge Admin":"—"))}</b></div><div class="cart-line"><span>Username</span><b>${escapeHtml(currentUser.username)}</b></div><div class="cart-line"><span>Account type</span><b>${escapeHtml(currentUser.role)}</b></div><div class="cart-line"><span>Email</span><b>${escapeHtml(currentUser.email || "Not available")}</b></div><div class="cart-line"><span>Mobile</span><b>${escapeHtml(currentUser.mobile || "Not available")}</b></div>`);
 $("#profileDashboard").onclick=()=>{renderDashboard();window.scrollTo({top:0,behavior:"smooth"});};
 if($("#switchAdminBtn")) $("#switchAdminBtn").onclick=()=>openAdminLoginModal();
 $("#profileLogout").onclick=logoutUser;
}

async function openAdminLoginModal(){
  let admins=[];
  try{ admins=await api("/auth/admins"); }catch{}
  const chips=admins.length
    ? `<div class="admin-picker">${admins.map((a,idx)=>`<button type="button" class="admin-chip" data-mobile="${escapeHtml(a.mobile)}"><b>${escapeHtml(a.owner_name || ("Admin "+(idx+1)))}</b><small>${escapeHtml(a.mobile)} · ${escapeHtml(a.username)}</small></button>`).join("")}</div>`
    : '<p class="muted">Enter your registered Admin mobile number and password.</p>';
  openModal(`<div class="modal-brand"><img src="/logo.png" alt="FarmBridge"></div>
    <h2>Admin Portal (${admins.length || 3} Admins)</h2>
    <p>Choose an admin account below and enter your password to manage product approvals, monitor farmers, buyers &amp; captains, and track ₹10 order commissions.</p>
    ${chips}
    <form id="adminQuickLoginForm">
      <input type="hidden" name="role" value="admin">
      <div class="field"><label>Admin mobile number *</label><input name="mobile" id="adminLoginMobile" inputmode="numeric" maxlength="10" required placeholder="Select an admin above or enter mobile" value="${escapeHtml(admins[0]?.mobile || "")}"></div>
      <div class="field"><label>Admin password *</label><input name="password" id="adminLoginPwd" type="password" required placeholder="Enter admin password"></div>
      <button class="btn btn-primary form-submit" type="submit">Open Admin Console</button>
    </form>`);
  document.querySelectorAll(".admin-chip").forEach((chip, idx)=>{
    if(idx===0) chip.classList.add("active");
    chip.onclick=()=>{
      document.querySelectorAll(".admin-chip").forEach(c=>c.classList.remove("active"));
      chip.classList.add("active");
      $("#adminLoginMobile").value=chip.dataset.mobile;
      $("#adminLoginPwd").focus();
    };
  });
  $("#adminQuickLoginForm").onsubmit=async e=>{
    e.preventDefault();
    const body=Object.fromEntries(new FormData(e.target).entries());
    try{
      const d=await api("/auth/login",{method:"POST",body:JSON.stringify(body)});
      currentUser=d.user;
      closeModal();
      toast(`Welcome, ${d.user.owner_name}!`);
      renderNav();
      renderDashboard();
    }catch(err){toast(err.message);}
  };
}

async function logoutUser(){
  try{
    await api("/auth/logout",{method:"POST"});
    currentUser=null;
    stopBuyerArrivalMonitor();
    renderNav();
    renderAuthPage("login");
  }catch(e){toast(e.message);}
}

function buildAuthFields(mode="login", role="buyer"){
  const isReg=mode==="register";
  const isForgot=mode==="forgot";
  if(isForgot){
    return `<div class="field"><label>Account type</label><select name="role" id="forgotRole">
      <option value="buyer" ${role==="buyer"?"selected":""}>Buyer</option>
      <option value="farmer" ${role==="farmer"?"selected":""}>Farmer</option>
    </select></div>
    <div class="field"><label>Registered Mobile Number *</label>
      <div style="display:flex;gap:8px;">
        <input name="mobile" id="forgotMobile" inputmode="numeric" pattern="[6-9][0-9]{9}" maxlength="10" required placeholder="10-digit mobile">
        <button type="button" class="btn btn-light" id="sendOtpBtn" style="white-space:nowrap;">Get OTP</button>
      </div>
    </div>
    <div id="otpDisplayBox"></div>
    <div id="otpStepFields" hidden>
      <div class="field"><label>Enter 6-digit OTP *</label><input name="otp" id="forgotOtp" inputmode="numeric" maxlength="6" placeholder="6-digit OTP"></div>
      <div class="field"><label>New Password * (8+ characters)</label><input name="new_password" id="forgotNewPwd" type="password" minlength="8"></div>
      <button class="btn btn-primary form-submit" type="submit">Verify OTP &amp; Log in</button>
    </div>`;
  }
  return `<div class="field"><label>Account type</label><select name="role"><option value="buyer" ${role==="buyer"?"selected":""}>Buyer (Order fresh produce)</option><option value="farmer" ${role==="farmer"?"selected":""}>Farmer (Sell your produce)</option>${isReg?"":`<option value="admin" ${role==="admin"?"selected":""}>Admin</option>`}</select></div>
  ${isReg?`<div class="form-grid">
  <div class="field"><label>Your name *</label><input name="owner_name" required></div><div class="field"><label>Farm / business name *</label><input name="farm_name" required></div>
  <div class="field"><label>Email *</label><input name="email" type="email" required></div><div class="field"><label>Mobile number *</label><input name="mobile" inputmode="numeric" pattern="[6-9][0-9]{9}" maxlength="10" required></div>
  <div class="field"><label>Organization telephone</label><input name="telephone"></div><div class="field"><label>Password * (8+ characters)</label><input name="password" type="password" minlength="8" required></div>
  <div class="field full" id="farmRegField" ${role==="farmer"?"":"hidden"}><label>Farm registration / Kisan ID (optional, helps the admin verify you)</label><input name="farm_registration_no" maxlength="60"></div>
  <div class="field full"><label>Farm / business address *</label><textarea name="farm_address" required rows="2"></textarea></div>
  <div class="field full"><label>Farm / business GPS location (optional — used for nearby Captain pickup matching)</label><div style="display:flex;gap:8px;align-items:center;"><button type="button" class="mini-btn" id="captureFarmGeo">Use Current Location</button><small id="farmGeoStatus" style="color:var(--muted)">Not captured</small></div><input type="hidden" name="latitude" id="farmLat"><input type="hidden" name="longitude" id="farmLng"></div></div>`:
  `<div class="field"><label>Mobile number</label><input name="mobile" inputmode="numeric" maxlength="10" required></div><div class="field"><label>Password</label><input name="password" type="password" required></div><div class="forgot-link-row"><button type="button" class="link-btn forgot-trigger">Forgot password?</button></div>`}
  <button class="btn btn-primary form-submit">${isReg?"Create account":"Log in"}</button>`;
}

function bindAuthForm(formId, mode, onSwitch){
  const isReg=mode==="register";
  const isForgot=mode==="forgot";
  const form=$(formId);
  if(isReg && $("#captureFarmGeo")){
    $("#captureFarmGeo").onclick=()=>{
      if(!("geolocation" in navigator)){$("#farmGeoStatus").textContent="Geolocation unavailable";return;}
      $("#farmGeoStatus").textContent="Requesting location permission...";
      navigator.geolocation.getCurrentPosition(pos=>{
        $("#farmLat").value=pos.coords.latitude.toFixed(8);
        $("#farmLng").value=pos.coords.longitude.toFixed(8);
        $("#farmGeoStatus").textContent=`Captured (${$("#farmLat").value}, ${$("#farmLng").value})`;
      },err=>{$("#farmGeoStatus").textContent="Location denied: "+err.message;},{enableHighAccuracy:true,timeout:10000});
    };
  }
  if(isReg && form?.role){form.role.addEventListener("change",()=>{const f=$("#farmRegField");if(f)f.hidden=form.role.value!=="farmer";});}
  const forgotBtn=form?.querySelector(".forgot-trigger");
  if(forgotBtn) forgotBtn.onclick=()=>onSwitch("forgot", form.role.value);
  const sw=form?.parentElement?.querySelector(".switch-auth");
  if(sw) sw.onclick=e=>{e.preventDefault();onSwitch(isReg||isForgot?"login":"register",form.role.value);};

  if(isForgot){
    const sendBtn=$("#sendOtpBtn");
    sendBtn.onclick=async ()=>{
      const role=form.role.value, mobile=$("#forgotMobile").value.trim();
      if(!/^[6-9]\d{9}$/.test(mobile)){toast("Enter a valid 10-digit mobile number.");return;}
      sendBtn.disabled=true;
      try{
        const res=await api("/auth/forgot-password",{method:"POST",body:JSON.stringify({role,mobile})});
        $("#otpDisplayBox").innerHTML=`<div class="otp-box">Account verified (${escapeHtml(res.account?.owner_name || role)}). Your OTP: <strong>${escapeHtml(res.otp)}</strong><br><small>Valid for ${res.expiresInMinutes} minutes (local mode).</small></div>`;
        $("#otpStepFields").hidden=false;
        $("#forgotOtp").required=true;
        $("#forgotNewPwd").required=true;
        toast("OTP generated for your account.");
      }catch(err){
        $("#otpDisplayBox").innerHTML="";
        toast(err.message);
      }finally{
        sendBtn.disabled=false;
      }
    };
    form.onsubmit=async e=>{
      e.preventDefault();
      const body=Object.fromEntries(new FormData(e.target).entries());
      try{
        const d=await api("/auth/reset-password",{method:"POST",body:JSON.stringify(body)});
        closeModal();
        toast(d.message);
        currentUser=d.user;
        renderNav();
        renderDashboard();
      }catch(err){toast(err.message);}
    };
    return;
  }

  form.onsubmit=async e=>{
    e.preventDefault();
    const body=Object.fromEntries(new FormData(e.target).entries());
    try{
      const d=await api("/auth/"+(isReg?"register":"login"),{method:"POST",body:JSON.stringify(body)});
      currentUser=d.user;
      closeModal();
      toast(d.message+" Username: "+(d.user.username||""));
      renderNav();
      renderDashboard();
    }catch(err){toast(err.message);}
  };
}

function renderAuthPage(mode="login", role="buyer"){
  const app=$("#app");
  if(!app) return;
  const isReg=mode==="register";
  const isForgot=mode==="forgot";
  app.innerHTML=`<section class="auth-page">
    <div class="auth-side">
      <img src="/logo.png" alt="FarmBridge — Grow, Order, Deliver" class="auth-side-logo">
      <span class="eyebrow">VERIFIED FARM-TO-BUYER MARKETPLACE</span>
      <h1>Fresh produce.<br><em>Directly from verified farmers.</em></h1>
      <p>Sign in or create a free Buyer or Farmer account to browse produce from many farms, order in one checkout, and track every order, payment and delivery.</p>
      <div class="auth-highlights">
        <div><span>✓</span>Admin-checked farmers and produce listings</div>
        <div><span>✓</span>Automated FarmBridge Captain delivery dispatch</div>
        <div><span>✓</span>Order, payment &amp; delivery status tracking</div>
      </div>
      <div class="hero-actions">
        <button class="btn btn-outline" id="browseGuestBtn">Browse Marketplace Catalog</button>
      </div>
    </div>
    <div class="auth-card">
      <div class="auth-tabs">
        <button type="button" id="pageTabLogin" class="${!isReg&&!isForgot?"active":""}">Log in</button>
        <button type="button" id="pageTabRegister" class="${isReg?"active":""}">Create account</button>
      </div>
      <h2>${isForgot?"Reset password with OTP":isReg?"Create your FarmBridge account":"Welcome back"}</h2>
      <p>${isForgot?"Verify your registered mobile number to receive an OTP and set a new password.":isReg?"Register as a farmer to sell, or as a buyer to order fresh produce.":"Log in with your mobile number and password."}</p>
      <form id="pageAuthForm">${buildAuthFields(mode, role)}</form>
      <p style="margin-top:14px;">${isReg||isForgot?'Already have an account? <a href="#" class="switch-auth">Log in</a>':'New to FarmBridge? <a href="#" class="switch-auth">Create an account</a>'}</p>
    </div>
  </section>`;
  $("#pageTabLogin").onclick=()=>renderAuthPage("login", $("#pageAuthForm").role?.value || "buyer");
  $("#pageTabRegister").onclick=()=>renderAuthPage("register", $("#pageAuthForm").role?.value || "buyer");
  $("#browseGuestBtn").onclick=()=>renderLanding();
  bindAuthForm("#pageAuthForm", mode, (nextMode, nextRole)=>renderAuthPage(nextMode, nextRole));
}

function authModal(mode="login", role="buyer"){
  const isReg=mode==="register";
  const isForgot=mode==="forgot";
  openModal(`<div class="modal-brand"><img src="/logo.png" alt="FarmBridge"></div><h2>${isForgot?"Reset password with OTP":isReg?"Create your FarmBridge account":"Welcome back"}</h2><p>${isForgot?"Verify your registered account to get an OTP.":"Log in or register to continue."}</p>
  <form id="authForm">${buildAuthFields(mode, role)}</form>
  <p>${isReg||isForgot?'Back to <a href="#" class="switch-auth">Log in</a>':'New to FarmBridge? <a href="#" class="switch-auth">Create an account</a>'}</p>`);
  bindAuthForm("#authForm", mode, (nextMode, nextRole)=>authModal(nextMode, nextRole));
}

function productCard(p,i){
 const badges=[p.farmer_verified?'<span class="badge badge-ok" title="Farm identity checked by a FarmBridge admin">✔ Verified farm</span>':"",'<span class="badge badge-ok" title="This listing was reviewed and approved by a FarmBridge admin">✔ Listing approved</span>',p.is_organic?'<span class="badge badge-organic">Organic</span>':"",p.quality_grade?`<span class="badge">Grade ${escapeHtml(p.quality_grade)}</span>`:""].join("");
 const meta=[p.harvest_date?"Harvested "+escapeHtml(String(p.harvest_date).slice(0,10)):"",p.origin_place?escapeHtml(p.origin_place):""].filter(Boolean).join(" · ");
 const rating=Number(p.farmer_review_count)>0?` · ★ ${p.farmer_rating} (${p.farmer_review_count})`:"";
 return `<article class="product-card"><div class="product-img">${p.image_url?`<img src="${escapeHtml(p.image_url)}" alt="${escapeHtml(p.name)}" style="width:100%;height:100%;object-fit:cover">`:icons[i%icons.length]}</div><div class="product-info"><small>${escapeHtml(p.category)} · Min ${p.min_quantity} ${escapeHtml(p.unit)}</small><h3>${escapeHtml(p.name)}</h3><div class="badges">${badges}</div><small>Sold by ${escapeHtml(p.farmer_name)}${rating}</small>${meta?`<small>${meta}</small>`:""}<div class="product-bottom"><span class="price">${money(p.price)} / ${escapeHtml(p.unit)}</span><button class="mini-btn" onclick="addToCart(${p.id})">Add +</button></div></div></article>`;
}

function getProductCategories(){
  const cats = [...new Set(products.map(p => String(p.category || "").trim()).filter(Boolean))];
  return cats.sort((a, b) => a.localeCompare(b));
}
function getFilteredProducts(){
  const q = catalogQuery.trim().toLowerCase();
  return products.filter(p => {
    const catOk = selectedCategory === "all" || String(p.category || "").trim().toLowerCase() === selectedCategory.toLowerCase();
    if(!catOk) return false;
    if(!q) return true;
    return [p.name, p.category, p.farmer_name, p.origin_place, p.description]
      .some(v => String(v || "").toLowerCase().includes(q));
  });
}
function renderCategoryPills(containerSel, onPick){
  const el = $(containerSel); if(!el) return;
  const cats = ["all", ...getProductCategories()];
  el.innerHTML = cats.map(c => `<button type="button" class="${selectedCategory === c ? "active" : ""}" data-cat="${escapeHtml(c)}">${c === "all" ? "All categories" : escapeHtml(c)}</button>`).join("");
  el.querySelectorAll("button").forEach(btn => {
    btn.onclick = () => { selectedCategory = btn.dataset.cat; renderCategoryPills(containerSel, onPick); onPick(); };
  });
}

function renderProducts(list=getFilteredProducts(), gridSel="#productGrid"){
 const grid=$(gridSel);if(!grid)return;
 grid.innerHTML=list.length?list.map(productCard).join(""):'<div class="empty">No matching approved produce listings found.</div>';
}

function escapeHtml(s=""){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}

async function loadProducts(){
  try{
    products=await api("/products");
    if($("#productGrid")) {
      renderCategoryPills("#landingCategoryPills", () => renderProducts(getFilteredProducts(), "#productGrid"));
      renderProducts(getFilteredProducts(), "#productGrid");
    }
    if($("#buyerProductGrid")) {
      renderCategoryPills("#buyerCategoryPills", () => renderProducts(getFilteredProducts(), "#buyerProductGrid"));
      renderProducts(getFilteredProducts(), "#buyerProductGrid");
    }
  }
  catch(e){
    const g=$("#productGrid") || $("#buyerProductGrid");
    if(g)g.innerHTML='<div class="empty">Could not load products. Check the server and database.</div>';
  }
}

window.addToCart=id=>{
 if(!currentUser){authModal("login","buyer");return;}
 if(currentUser.role!=="buyer"){toast("Only buyer accounts can add products to a cart.");return;}
 const p=products.find(x=>x.id===id);if(!p)return;
 const existing=cart.find(x=>x.product_id===id);const currentQty=existing?Number(existing.quantity):0;
 const suggested=Math.max(Number(p.min_quantity),currentQty+Number(p.min_quantity));
 const answer=prompt(`Enter quantity for ${p.name}.\nMinimum order: ${p.min_quantity} ${p.unit}.\nAvailable stock: ${p.stock_quantity}.`,String(suggested));
 if(answer===null)return;
 const qty=Number(answer);
 if(!Number.isInteger(qty)||qty<Number(p.min_quantity)){toast(`Minimum order quantity is ${p.min_quantity}.`);return;}
 if(qty>Number(p.stock_quantity)){toast(`Only ${p.stock_quantity} ${p.unit} are available.`);return;}
 if(existing)existing.quantity=qty;else cart.push({product_id:id,quantity:qty});
 saveCart();toast(`${p.name}: ${qty} ${p.unit} added to cart.`);showCart();
};

function saveCart(){
 localStorage.setItem("fb_cart",JSON.stringify(cart));
 const btn=$("#thirdAction");
 if(btn && currentUser?.role==="buyer") btn.textContent=`Open cart (${cart.length})`;
}
function getCartTotals(){
 let subtotal=0;
 const farmers=new Set();
 const validItems=[];
 for(const x of cart){
   const p=products.find(pr=>pr.id===x.product_id);
   if(!p) continue;
   subtotal += Number(p.price) * Number(x.quantity);
   farmers.add(p.farmer_id);
   validItems.push({item:x, product:p});
 }
 const delivery=farmers.size * 40;
 const commission=farmers.size * 10;
 return {subtotal, farmerCount:farmers.size, delivery, commission, total:subtotal+delivery+commission, validItems};
}
window.updateCartQty=(id, newQty)=>{
 const p=products.find(x=>x.id===id); if(!p) return;
 const entry=cart.find(x=>x.product_id===id); if(!entry) return;
 const qty=Number(newQty);
 if(!Number.isInteger(qty) || qty<Number(p.min_quantity)){
   toast(`Minimum order quantity for ${p.name} is ${p.min_quantity} ${p.unit}.`);
   showCart();
   return;
 }
 if(qty>Number(p.stock_quantity)){
   toast(`Only ${p.stock_quantity} ${p.unit} are available.`);
   showCart();
   return;
 }
 entry.quantity=qty;
 saveCart();
 showCart();
};
window.removeFromCart=id=>{
 cart=cart.filter(x=>x.product_id!==id);
 saveCart();
 toast("Product removed from cart.");
 showCart();
};
window.clearCart=()=>{
 cart=[];
 saveCart();
 toast("Cart cleared.");
 showCart();
};
function showCart(){
 const {subtotal, farmerCount, delivery, commission, total, validItems}=getCartTotals();
 openModal(`<h2>Your cart</h2><p>Adjust quantities or remove products before checkout. Amounts update automatically.</p>
 ${validItems.length?validItems.map(({item:x,product:p})=>`
   <div class="cart-item-row">
     <div class="cart-item-info">
       <b>${escapeHtml(p.name)}</b>
       <small>${escapeHtml(p.farmer_name)} · ${money(p.price)} / ${escapeHtml(p.unit)} · Min ${p.min_quantity} · Stock ${p.stock_quantity}</small>
     </div>
     <div class="cart-qty-wrap">
       <button type="button" class="qty-btn" onclick="updateCartQty(${p.id}, ${Number(x.quantity)-1})">−</button>
       <input type="number" class="qty-input" min="${p.min_quantity}" max="${p.stock_quantity}" value="${x.quantity}" onchange="updateCartQty(${p.id}, this.value)">
       <button type="button" class="qty-btn" onclick="updateCartQty(${p.id}, ${Number(x.quantity)+1})">+</button>
     </div>
     <div style="text-align:right;min-width:92px;">
       <b style="display:block;color:var(--navy);">${money(p.price*x.quantity)}</b>
       <button type="button" class="remove-btn" onclick="removeFromCart(${p.id})">Remove</button>
     </div>
   </div>`).join(""):'<p>Your cart is empty.</p>'}
 ${validItems.length?`<div class="cart-summary-box">
   <div class="cart-summary-row"><span>Items Subtotal</span><b>${money(subtotal)}</b></div>
   <div class="cart-summary-row"><span>Delivery (${farmerCount} farmer pickup${farmerCount>1?"s":""})</span><b>${money(delivery)}</b></div>
   <div class="cart-summary-row"><span>Platform Commission (${farmerCount} × ₹10)</span><b>${money(commission)}</b></div>
   <div class="cart-summary-row total"><span>Total Payable</span><span>${money(total)}</span></div>
 </div>`:""}
 <div style="display:flex;gap:10px;margin-top:14px;">
   ${validItems.length?'<button type="button" class="btn btn-outline" id="clearCartBtn">Clear cart</button>':""}
   <button class="btn btn-primary" style="flex:1;" id="checkoutBtn" ${validItems.length?"":"disabled"}>Continue to checkout (${money(total)})</button>
 </div>`);
 if($("#clearCartBtn")) $("#clearCartBtn").onclick=clearCart;
 $("#checkoutBtn").onclick=checkout;
}

async function checkout(){
 try{
  const addresses=await api("/addresses");
  const {subtotal, farmerCount, delivery, commission, total}=getCartTotals();
  openModal(`<h2>Checkout</h2><p>Choose where your order should be delivered.</p>
  <div class="cart-summary-box" style="margin-bottom:12px;">
    <div class="cart-summary-row"><span>Items Subtotal</span><b>${money(subtotal)}</b></div>
    <div class="cart-summary-row"><span>Delivery (${farmerCount} farmer pickup${farmerCount>1?"s":""})</span><b>${money(delivery)}</b></div>
    <div class="cart-summary-row"><span>Platform Commission (${farmerCount} × ₹10)</span><b>${money(commission)}</b></div>
    <div class="cart-summary-row total"><span>Total Payable</span><span>${money(total)}</span></div>
  </div>
  <form id="checkoutForm"><div class="field"><label>Delivery address</label><select name="address_id" ${addresses.length?"required":""}>${addresses.map(a=>`<option value="${a.id}">${escapeHtml(a.label)} — ${escapeHtml(a.address_line)}, ${escapeHtml(a.city)}</option>`).join("")}</select></div><div class="notice">${addresses.length?"":"No saved address. Add a delivery address below."}</div>${addresses.length?"":`<div class="form-grid"><div class="field"><label>Recipient</label><input name="recipient_name" required></div><div class="field"><label>Mobile</label><input name="mobile" required></div><div class="field full"><label>Address</label><textarea name="address_line" required></textarea></div><div class="field"><label>City</label><input name="city" required></div><div class="field"><label>State</label><input name="state" value="Telangana" required></div><div class="field"><label>Pincode</label><input name="pincode" required></div><div class="field full"><label>Delivery GPS Coordinates (used to assign nearby FarmBridge Captains)</label><div style="display:flex;gap:8px;align-items:center;"><button type="button" class="mini-btn" id="captureAddrGeo">Share Location</button><small id="addrGeoStatus" style="color:var(--muted)">Optional</small></div><input type="hidden" name="latitude" id="addrLat"><input type="hidden" name="longitude" id="addrLng"></div></div>`}<div class="field"><label>Payment method</label><select name="payment_method"><option value="cod">Cash on delivery</option><option value="upi">UPI (payment setup required)</option><option value="online">Online (gateway setup required)</option></select></div><button class="btn btn-primary form-submit">Place order (${money(total)})</button></form>`);
 if($("#captureAddrGeo")){
  $("#captureAddrGeo").onclick=()=>{
   if(!("geolocation" in navigator)){$("#addrGeoStatus").textContent="Geolocation unavailable";return;}
   $("#addrGeoStatus").textContent="Requesting location permission...";
   navigator.geolocation.getCurrentPosition(pos=>{
    $("#addrLat").value=pos.coords.latitude.toFixed(8);
    $("#addrLng").value=pos.coords.longitude.toFixed(8);
    $("#addrGeoStatus").textContent=`Captured (${$("#addrLat").value}, ${$("#addrLng").value})`;
   },err=>{$("#addrGeoStatus").textContent="Permission declined: "+err.message;},{enableHighAccuracy:true,timeout:10000});
  };
 }
 $("#checkoutForm").onsubmit=async e=>{e.preventDefault();try{const f=new FormData(e.target),v=Object.fromEntries(f.entries());let aid=v.address_id;if(!aid){const a=await api("/addresses",{method:"POST",body:JSON.stringify({...v,label:"Shop",is_default:true})});aid=a.id;}
 const d=await api("/orders",{method:"POST",body:JSON.stringify({address_id:Number(aid),payment_method:v.payment_method,items:cart})});cart=[];saveCart();openModal(`<h2>Order placed!</h2><p>Your order has been sent to the farmer and nearby FarmBridge Captains are being notified.</p>${d.orders.map(o=>`<div class="cart-line"><b>${o.order_number}</b><span class="status">${o.dispatch?.matched>0?`Notified ${o.dispatch.matched} captain(s)`:"Pending captain match"}</span></div>`).join("")}<button class="btn btn-primary form-submit" id="goOrders">View my orders</button>`);$("#goOrders").onclick=()=>{ closeModal();renderDashboard();};}catch(err){toast(err.message);}};
 }catch(e){toast(e.message);}
}

function renderLanding(){
  const tpl=$("#landingTemplate"), app=$("#app");
  if(!tpl || !app) return;
  app.innerHTML="";
  app.appendChild(tpl.content.cloneNode(true));
  renderCategoryPills("#landingCategoryPills", () => renderProducts(getFilteredProducts(), "#productGrid"));
  renderProducts(getFilteredProducts(), "#productGrid");
  $("#joinBtn").onclick=()=>renderAuthPage("register");
  $("#nearbyJoin").onclick=()=>renderAuthPage("register");
  $("#ctaRegister").onclick=()=>renderAuthPage("register");
  $("#exploreBtn").onclick=()=>$("#products").scrollIntoView({behavior:"smooth"});
  const sb=$("#searchBox");
  sb.value=catalogQuery;
  sb.oninput=e=>{ catalogQuery=e.target.value; renderProducts(getFilteredProducts(), "#productGrid"); };
}

function renderDashboard(){
 const app=$("#app");if(!currentUser){renderAuthPage("login");return;}
 renderNav();
 if(currentUser.role==="admin"){stopBuyerArrivalMonitor();renderAdminDashboard();return;}
 if(currentUser.role==="buyer"){
   startBuyerArrivalMonitor();
   if("Notification" in window && Notification.permission==="default"){
     Notification.requestPermission().catch(()=>{});
   }
 }else{
   stopBuyerArrivalMonitor();
 }
 app.innerHTML=`<section class="dashboard"><div class="dash-head"><div><span class="eyebrow">${currentUser.role.toUpperCase()} DASHBOARD</span><h2>Welcome, ${escapeHtml(currentUser.owner_name)}</h2><p>${escapeHtml(currentUser.farm_name)} · Username: ${escapeHtml(currentUser.username)}</p></div><div><button class="btn btn-outline" id="homeBtn">Marketplace</button> <button class="btn btn-light" id="logoutBtn">Log out</button></div></div>${verificationBanner()}<div class="dash-grid"><div class="dash-card"><h3>${currentUser.role==="farmer"?"Manage products":"Explore marketplace"}</h3><p>${currentUser.role==="farmer"?"List produce with harvest details, minimum quantities and stock.":"Browse verified produce by category or search and order in one checkout."}</p><button class="btn btn-primary" id="primaryAction">${currentUser.role==="farmer"?"Add product":"Browse products"}</button></div><div class="dash-card"><h3>${currentUser.role==="farmer"?"Incoming orders":"My orders"}</h3><p>View order details and current fulfillment status.</p><button class="btn btn-outline" id="ordersAction">View orders</button></div><div class="dash-card"><h3>${currentUser.role==="farmer"?"Delivery scheduling":"Shopping cart"}</h3><p>${currentUser.role==="farmer"?"Assign own vehicle or dispatch a FarmBridge Captain.":"Adjust quantities, remove items, or checkout."}</p><button class="btn btn-outline" id="thirdAction">${currentUser.role==="farmer"?"Manage deliveries":`Open cart (${cart.length})`}</button></div></div><div id="dashContent" class="dash-panel"><h3>Getting started</h3><p>Select an action above to continue.</p></div></section>`;
 $("#homeBtn").onclick=()=>renderLanding();$("#logoutBtn").onclick=logoutUser;
 $("#primaryAction").onclick=()=>currentUser.role==="farmer"?productForm():browseDashboard();
 $("#ordersAction").onclick=loadOrders;$("#thirdAction").onclick=()=>currentUser.role==="farmer"?loadOrders(true):showCart();
 if(currentUser.role==="farmer")productForm();
 else if(currentUser.role==="buyer")browseDashboard();
}

function verificationBanner(){
 if(currentUser.role!=="farmer"||currentUser.verification_status==="verified")return "";
 if(currentUser.verification_status==="rejected")return `<div class="notice notice-warn"><b>Your farm verification was not approved.</b> ${escapeHtml(currentUser.verification_note||"Contact support for details.")}</div>`;
 return '<div class="notice notice-warn"><b>Verification pending.</b> You can prepare listings now. Buyers will see them once an admin verifies your farm and approves each listing.</div>';
}

function browseDashboard(){
 const c=$("#dashContent");
 c.innerHTML=`
   <div class="buyer-catalog-bar">
     <div>
       <h3 style="margin:0;">Browse fresh produce</h3>
       <small class="muted">Filter by category or search by product, farmer, or origin.</small>
     </div>
     <input id="buyerSearchBox" class="search" placeholder="Search produce, category, or farm..." value="${escapeHtml(catalogQuery)}">
   </div>
   <div id="buyerCategoryPills" class="filter-pills" style="margin-bottom:16px;"></div>
   <div id="buyerProductGrid" class="product-grid"></div>`;
 renderCategoryPills("#buyerCategoryPills", () => renderProducts(getFilteredProducts(), "#buyerProductGrid"));
 renderProducts(getFilteredProducts(), "#buyerProductGrid");
 $("#buyerSearchBox").oninput = e => {
   catalogQuery = e.target.value;
   renderProducts(getFilteredProducts(), "#buyerProductGrid");
 };
}

async function productForm(editId=null){
 const c=$("#dashContent");
 let rows=[];try{rows=await api("/products/mine");}catch(e){c.innerHTML=`<p>${escapeHtml(e.message)}</p>`;return;}
 const selected=editId?rows.find(p=>p.id===editId):null;
 c.innerHTML=`<h3>${selected?"Edit product":"Add a product"}</h3>
 <form id="productForm" class="form-grid" enctype="multipart/form-data"><input type="hidden" name="is_active" value="${selected?.is_active===0?"false":"true"}">
 <div class="field"><label>Product name *</label><input name="name" required value="${escapeHtml(selected?.name||"")}"></div>
 <div class="field"><label>Category *</label><input name="category" required placeholder="Vegetables, Fruits, Grains..." value="${escapeHtml(selected?.category||"")}"></div>
 <div class="field"><label>Price (₹ per unit) *</label><input name="price" type="number" min=".01" step=".01" required value="${selected?.price??""}"></div>
 <div class="field"><label>Minimum quantity *</label><input name="min_quantity" type="number" min="1" step="1" value="${selected?.min_quantity??1}" required></div>
 <div class="field"><label>Available stock *</label><input name="stock_quantity" type="number" min="0" step="1" value="${selected?.stock_quantity??100}" required></div>
 <div class="field"><label>Unit</label><input name="unit" value="${escapeHtml(selected?.unit||"kg")}" required></div>
 <div class="field"><label>Harvest date</label><input name="harvest_date" type="date" max="${new Date().toISOString().slice(0,10)}" value="${escapeHtml(String(selected?.harvest_date||"").slice(0,10))}"></div>
 <div class="field"><label>Origin (village / district)</label><input name="origin_place" maxlength="160" value="${escapeHtml(selected?.origin_place||"")}"></div>
 <div class="field"><label>Quality grade</label><select name="quality_grade"><option value="">Not graded</option>${["A","B","C"].map(g=>`<option value="${g}" ${selected?.quality_grade===g?"selected":""}>Grade ${g}</option>`).join("")}</select></div>
 <div class="field"><label>Grown organically?</label><select name="is_organic"><option value="false">No</option><option value="true" ${selected?.is_organic?"selected":""}>Yes</option></select></div>
 <div class="field full"><label>Description</label><textarea name="description">${escapeHtml(selected?.description||"")}</textarea></div>
 <div class="field full"><label>Product image (JPG, PNG or WEBP; max 5 MB)</label><input name="image" type="file" accept="image/jpeg,image/png,image/webp" id="productImage">${selected?.image_url?`<img src="${escapeHtml(selected.image_url)}" alt="Current product image" style="display:block;max-width:120px;max-height:100px;object-fit:cover;margin-top:8px">`:""}<img id="imagePreview" alt="Image preview" style="display:none;max-width:120px;max-height:100px;object-fit:cover;margin-top:8px"></div>
 <div class="field full"><button class="btn btn-primary">${selected?"Save changes":"Add product"}</button> ${selected?'<button type="button" class="btn btn-light" id="cancelEdit">Cancel edit</button>':""}</div></form>
 <h3>Your product listings</h3><div id="myProducts">${rows.length?rows.map(p=>`<div class="cart-line"><div><b>${escapeHtml(p.name)}</b><small style="display:block">${p.is_active?"On sale":"Removed from sale"} · ${money(p.price)} · Stock ${p.stock_quantity} · Min ${p.min_quantity}</small><small style="display:block"><span class="status status-${p.verification_status}">${p.verification_status==="approved"?"Approved — visible to buyers":p.verification_status==="pending"?"Awaiting admin review — not visible yet":"Rejected"}</span>${p.verification_status==="rejected"&&p.review_note?` Reason: ${escapeHtml(p.review_note)}`:""}</small></div><span><button class="mini-btn" onclick="editProduct(${p.id})">Edit</button> ${p.is_active?`<button class="mini-btn" onclick="removeProduct(${p.id})">Remove</button>`:'<button class="mini-btn" onclick="restoreProduct(${p.id})">Relist</button>'}</span></div>`).join(""):'<p>You have not listed any products yet.</p>'}</div>`;
 $("#productImage").onchange=e=>{const file=e.target.files[0],preview=$("#imagePreview");if(!file){preview.style.display="none";return;}if(file.size>5*1024*1024){toast("Image must be 5 MB or smaller.");e.target.value="";preview.style.display="none";return;}preview.src=URL.createObjectURL(file);preview.style.display="block";};
 if(selected)$("#cancelEdit").onclick=()=>productForm();
 $("#productForm").onsubmit=async e=>{e.preventDefault();try{const data=new FormData(e.target);const d=await api(selected?`/products/${selected.id}`:"/products",{method:selected?"PUT":"POST",body:data});toast(d.message||(selected?"Product updated.":"Product added."));await loadProducts();productForm();}catch(err){toast(err.message);}};
}

window.editProduct=id=>productForm(id);
window.removeProduct=async id=>{if(!confirm("Remove this product from sale?"))return;try{await api("/products/"+id,{method:"DELETE"});toast("Product removed from sale.");await loadProducts();productForm();}catch(e){toast(e.message);}};
window.restoreProduct=async id=>{try{const rows=await api("/products/mine"),p=rows.find(x=>x.id===id);if(!p)return;const fd=new FormData();["name","category","description","price","min_quantity","stock_quantity","unit","harvest_date","origin_place","quality_grade","is_organic"].forEach(k=>fd.append(k,p[k]??""));fd.append("is_active","true");await api(`/products/${id}`,{method:"PUT",body:fd});toast("Product relisted.");productForm();}catch(e){toast(e.message);}};

const STATUS_LABEL={placed:"Placed",accepted:"Accepted",packed:"Packed",out_for_delivery:"Out for delivery",delivered:"Delivered",cancelled:"Cancelled"};
const label=v=>STATUS_LABEL[v]||String(v||"").replace(/_/g," ");
async function loadOrders(deliveries=false){
 const c=$("#dashContent");c.innerHTML="<p>Loading orders...</p>";
 const isFarmer=currentUser.role==="farmer";
 try{const rows=await api(isFarmer?"/orders/incoming":"/orders/mine");
 c.innerHTML=`<h3>${isFarmer?"Incoming orders":"Your orders"}</h3>${rows.length?rows.map(o=>{
  const pay=`${escapeHtml(String(o.payment_method).toUpperCase())} · <span class="status status-pay-${o.payment_status}">${escapeHtml(o.payment_status)}</span>${o.transaction_ref?` · Ref ${escapeHtml(o.transaction_ref)}`:""}`;
  const farmerActions=isFarmer?`<div class="field"><label>Next step</label>${o.next_statuses.length?`<select id="status-${o.id}">${o.next_statuses.map(st=>`<option value="${st}">${label(st)}</option>`).join("")}</select>`:`<small>No further status changes.</small>`}<div class="order-actions">${o.next_statuses.length?`<button class="mini-btn" onclick="updateStatus(${o.id})">Update status</button>`:""}${o.status!=="cancelled"&&o.payment_status==="pending"?`<button class="mini-btn" onclick="confirmPayment(${o.id},'paid')">Mark payment received</button><button class="mini-btn" onclick="confirmPayment(${o.id},'failed')">Mark payment failed</button>`:""}<button class="mini-btn" onclick="scheduleDelivery(${o.id})">Manage delivery</button></div></div>`:"";
  const buyerActions=!isFarmer&&["placed","accepted"].includes(o.status)?`<button class="mini-btn" onclick="cancelMyOrder(${o.id})">Cancel order</button>`:"";
  const arrivalBanner=!isFarmer&&o.arrived_at&&!["delivered","cancelled"].includes(o.status)?`<div class="arrival-alert-banner"><span>📍 <b>Captain has arrived at your location!</b>${o.driver_name?` (${escapeHtml(o.driver_name)}${o.driver_mobile?` · ${escapeHtml(o.driver_mobile)}`:""})`:""}</span><span>Arrived ${new Date(o.arrived_at).toLocaleTimeString()}</span></div>`:"";
  return `<div class="dash-panel"><div class="dash-head"><div><b>${escapeHtml(o.order_number)}</b><p>${isFarmer?"Buyer: "+escapeHtml(o.buyer_name):"Farmer: "+escapeHtml(o.farmer_name)}</p></div><span class="status status-${o.status}">${label(o.status)} · Delivery: ${escapeHtml(label(o.delivery_status||"PENDING").toLowerCase())}</span></div>${arrivalBanner}<p>${(o.items||[]).map(i=>`${escapeHtml(i.product_name)} × ${i.quantity}`).join(" · ")}</p><b>Total: ${money(o.total)}</b> <small class="muted">(Items ${money(o.subtotal)} + Delivery ${money(o.delivery_charge)} + Commission ${money(o.commission_amount ?? 10)})</small><p style="font-size:13px;color:var(--muted)">Payment: ${pay}</p><p style="font-size:13px;color:var(--muted)">Provider: ${o.provider==="captain"?"FarmBridge Captain":"Own vehicle"}${o.driver_name?` · Captain/Driver: ${escapeHtml(o.driver_name)}`:""}${o.vehicle_details?` (${escapeHtml(o.vehicle_details)})`:""}${o.tracking_note?` · ${escapeHtml(o.tracking_note)}`:""}</p>${o.cancel_reason&&o.status==="cancelled"?`<p style="font-size:13px">Cancelled: ${escapeHtml(o.cancel_reason)}</p>`:""}${farmerActions}<div class="order-actions"><button class="mini-btn" onclick="viewOrderTimeline(${o.id})">Order timeline</button><button class="mini-btn" onclick="viewOrderMap(${o.id})">Live route map</button><button class="mini-btn" onclick="viewDeliveryHistory(${o.id})">Delivery history</button>${buyerActions}</div></div>`;}).join(""):"<p>No orders yet.</p>"}`;
 }catch(e){c.innerHTML=`<p>${escapeHtml(e.message)}</p>`;}
}

window.confirmPayment=async(id,status)=>{
 let ref=null;
 if(status==="paid"){ref=prompt("Payment reference / UPI transaction ID (optional):","");if(ref===null)return;}
 else if(!confirm("Mark this payment as failed?"))return;
 try{const d=await api(`/orders/${id}/payment`,{method:"PATCH",body:JSON.stringify({status,transaction_ref:ref})});toast(d.message);loadOrders();}catch(e){toast(e.message);}
};
window.cancelMyOrder=async id=>{
 const reason=prompt("Why are you cancelling this order? (optional)","");if(reason===null)return;
 try{const d=await api(`/orders/${id}/cancel`,{method:"POST",body:JSON.stringify({reason})});toast(d.message);loadOrders();}catch(e){toast(e.message);}
};
window.viewOrderTimeline=async id=>{
 try{const t=await api(`/orders/${id}/timeline`);
 const line=e=>`<div class="timeline-item"><span class="timeline-dot ${e.kind==="payment"?"pay":""}"></span><div><b>${e.kind==="payment"?"Payment: ":"Order: "}${escapeHtml(label(e.status))}</b><small>${new Date(e.created_at).toLocaleString()}${e.actor_name?` · ${escapeHtml(e.actor_name)} (${escapeHtml(e.actor_role||"")})`:""}</small>${e.note?`<small>${escapeHtml(e.note)}</small>`:""}</div></div>`;
 openModal(`<h2>Order ${escapeHtml(t.order_number)}</h2><div class="cart-line"><span>Order status</span><b>${escapeHtml(label(t.status))}</b></div><div class="cart-line"><span>Payment</span><b>${escapeHtml(String(t.payment.method||"").toUpperCase())} · ${escapeHtml(t.payment.status||"")}</b></div><div class="cart-line"><span>Items Subtotal</span><b>${money(t.subtotal)}</b></div><div class="cart-line"><span>Delivery Charge</span><b>${money(t.delivery_charge)}</b></div><div class="cart-line"><span>Platform Commission</span><b>${money(t.commission_amount ?? 10)}</b></div><div class="cart-line"><span>Total</span><b>${money(t.total)}</b></div><h3 style="margin-top:16px">Timeline</h3><div class="timeline">${t.events.map(line).join("")||"<p>No events yet.</p>"}</div>${t.delivery_history.length?`<h3 style="margin-top:16px">Delivery</h3><div class="timeline">${t.delivery_history.map(h=>`<div class="timeline-item"><span class="timeline-dot"></span><div><b>${escapeHtml(h.status.replace(/_/g," "))}</b><small>${new Date(h.created_at).toLocaleString()}</small>${h.note?`<small>${escapeHtml(h.note)}</small>`:""}</div></div>`).join("")}</div>`:""}`,true);
 }catch(e){toast(e.message);}
};

function animateBikeMarker(marker, targetLatLng){
  const start=marker.getLatLng();
  if(!start || (start.lat===targetLatLng[0] && start.lng===targetLatLng[1])) return;
  const startTime=performance.now(), duration=850;
  function step(now){
    const t=Math.min(1, (now-startTime)/duration);
    marker.setLatLng([start.lat+(targetLatLng[0]-start.lat)*t, start.lng+(targetLatLng[1]-start.lng)*t]);
    if(t<1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}
async function drawRoadRoute(map, pickup, dropoff){
  const pLat=Number(pickup.latitude), pLng=Number(pickup.longitude);
  const dLat=Number(dropoff.latitude), dLng=Number(dropoff.longitude);
  if(!Number.isFinite(pLat)||!Number.isFinite(pLng)||!Number.isFinite(dLat)||!Number.isFinite(dLng)) return null;
  try{
    const res=await fetch(`https://router.project-osrm.org/route/v1/driving/${pLng},${pLat};${dLng},${dLat}?overview=full&geometries=geojson`);
    const json=await res.json();
    const coords=json?.routes?.[0]?.geometry?.coordinates;
    if(Array.isArray(coords) && coords.length){
      const latlngs=coords.map(c=>[c[1], c[0]]);
      L.polyline(latlngs, {color:"#1B5E3A", weight:6, opacity:0.85}).addTo(map);
      L.polyline(latlngs, {color:"#FD6101", weight:2.5, opacity:0.9, dashArray:"8 8"}).addTo(map);
      return latlngs;
    }
  }catch{}
  const fallback=[[pLat,pLng],[dLat,dLng]];
  L.polyline(fallback, {color:"#1B5E3A", weight:4, dashArray:"8 8"}).addTo(map);
  return fallback;
}
function renderTrackingMeta(t){
  const capHtml=t.captain
    ? `<div><small>Assigned Captain</small><b>${escapeHtml(t.captain.name || "Captain")}</b> (${escapeHtml((t.captain.vehicle_type || "bike").toUpperCase())}${t.captain.vehicle_number ? " · " + escapeHtml(t.captain.vehicle_number) : ""})<br><small style="font-weight:500;">${t.captain.latitude && t.captain.longitude ? `Live GPS: ${Number(t.captain.latitude).toFixed(4)}, ${Number(t.captain.longitude).toFixed(4)} (${t.captain.location_updated_at ? new Date(t.captain.location_updated_at).toLocaleTimeString() : "just now"})` : "Waiting for Captain GPS update..."}</small></div>`
    : `<div><small>Assigned Captain</small><b>Searching nearby captains...</b></div>`;
  const arrivedBanner=t.timestamps?.arrived_at && t.delivery_status !== "DELIVERED"
    ? `<div class="arrival-alert-banner"><span>📍 <b>Captain has arrived at your delivery location!</b></span><span>${new Date(t.timestamps.arrived_at).toLocaleTimeString()}</span></div>`
    : "";
  return `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
      <h2 style="margin:0;">Route &amp; Live Tracking · ${escapeHtml(t.order_number)}</h2>
      <span class="status">${escapeHtml(t.delivery_status)}</span>
    </div>
    ${arrivedBanner}
    <div class="route-meta">
      <div><small>Pickup (Farmer)</small><b>${escapeHtml(t.pickup.farm_name)}</b><br><small style="font-weight:500;">${escapeHtml(t.pickup.address || "")}</small></div>
      <div><small>Delivery Address</small><b>${escapeHtml(t.dropoff.recipient_name)}</b><br><small style="font-weight:500;">${escapeHtml(t.dropoff.address_line)}, ${escapeHtml(t.dropoff.city)} ${escapeHtml(t.dropoff.pincode)}</small></div>
      ${capHtml}
      <div><small>Estimated Distance &amp; Fee</small><b>${t.distance_km ? `${t.distance_km} km` : "Calculating"} · ${money(t.delivery_fee)}</b><br><small style="font-weight:500;">${escapeHtml(t.tracking_note || "")}</small></div>
    </div>
  `;
}
window.viewOrderMap=async id=>{
  try{
    const t=await api(`/deliveries/${id}/tracking`);
    const pCoords=t.pickup.latitude&&t.pickup.longitude?`${t.pickup.latitude},${t.pickup.longitude}`:null;
    const dCoords=t.dropoff.latitude&&t.dropoff.longitude?`${t.dropoff.latitude},${t.dropoff.longitude}`:null;
    const gmaps=pCoords&&dCoords?`https://www.google.com/maps/dir/?api=1&origin=${pCoords}&destination=${dCoords}`:(dCoords?`https://www.google.com/maps/search/?api=1&query=${dCoords}`:null);
    openModal(`
      <div id="routeMetaBox">${renderTrackingMeta(t)}</div>
      <div id="buyerRouteMap" class="route-map"></div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
        <small style="color:var(--muted);">Auto-refreshing Captain bike position every 4 seconds.</small>
        ${gmaps?`<a class="btn btn-outline" href="${gmaps}" target="_blank" rel="noopener">Open in Google Maps ↗</a>`:""}
      </div>
    `, true);

    const mapEl=$("#buyerRouteMap");
    if(typeof L==="undefined"){
      mapEl.innerHTML='<div class="empty">Map library unavailable offline. Use Google Maps link below if coordinates exist.</div>';
      return;
    }
    const pts=[];
    if(t.pickup.latitude&&t.pickup.longitude) pts.push([Number(t.pickup.latitude), Number(t.pickup.longitude)]);
    if(t.dropoff.latitude&&t.dropoff.longitude) pts.push([Number(t.dropoff.latitude), Number(t.dropoff.longitude)]);
    if(t.captain?.latitude&&t.captain?.longitude) pts.push([Number(t.captain.latitude), Number(t.captain.longitude)]);
    if(!pts.length){
      mapEl.innerHTML='<div class="empty">GPS coordinates are not available on this order yet. Share GPS on the farm/delivery address to view the route map.</div>';
      return;
    }

    const map=L.map(mapEl).setView(pts[0], 13);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",{attribution:"&copy; OpenStreetMap contributors"}).addTo(map);
    const pickupIcon=L.divIcon({className:"",html:'<div class="rb-pin">🏪</div>',iconSize:[34,34],iconAnchor:[17,17]});
    const dropIcon=L.divIcon({className:"",html:'<div class="rb-pin dropoff">📍</div>',iconSize:[34,34],iconAnchor:[17,17]});
    const bikeIcon=L.divIcon({className:"",html:'<div class="rb-bike-pin">🛵</div>',iconSize:[38,38],iconAnchor:[19,19]});

    if(t.pickup.latitude&&t.pickup.longitude) L.marker([Number(t.pickup.latitude), Number(t.pickup.longitude)],{icon:pickupIcon}).addTo(map).bindPopup("Pickup: "+escapeHtml(t.pickup.farm_name));
    if(t.dropoff.latitude&&t.dropoff.longitude) L.marker([Number(t.dropoff.latitude), Number(t.dropoff.longitude)],{icon:dropIcon}).addTo(map).bindPopup("Delivery: "+escapeHtml(t.dropoff.address_line));
    await drawRoadRoute(map, t.pickup, t.dropoff);

    let bikeMarker=null;
    if(t.captain?.latitude&&t.captain?.longitude){
      bikeMarker=L.marker([Number(t.captain.latitude), Number(t.captain.longitude)],{icon:bikeIcon,zIndexOffset:1000}).addTo(map).bindPopup("FarmBridge Captain");
    }
    if(pts.length>1) map.fitBounds(pts, {padding:[36,36]});
    trackingMapState={map, bikeMarker, bikeIcon};

    trackingPollTimer=setInterval(async ()=>{
      if(!$("#buyerRouteMap")){ clearInterval(trackingPollTimer); trackingPollTimer=null; return; }
      try{
        const latest=await api(`/deliveries/${id}/tracking`);
        const metaBox=$("#routeMetaBox");
        if(metaBox) metaBox.innerHTML=renderTrackingMeta(latest);
        if(currentUser?.role==="buyer" && latest.timestamps?.arrived_at && latest.delivery_status!=="DELIVERED"){
          const key = `${id}:${latest.timestamps.arrived_at}`;
          if(!getSeenArrivals().has(key)){
            markArrivalSeen(key);
            playAlertChime();
            toast(`Captain has arrived at your location for Order ${latest.order_number}!`);
          }
        }
        if(latest.captain?.latitude&&latest.captain?.longitude){
          const pos=[Number(latest.captain.latitude), Number(latest.captain.longitude)];
          if(trackingMapState.bikeMarker){
            animateBikeMarker(trackingMapState.bikeMarker, pos);
          }else{
            trackingMapState.bikeMarker=L.marker(pos,{icon:trackingMapState.bikeIcon,zIndexOffset:1000}).addTo(trackingMapState.map).bindPopup("FarmBridge Captain");
          }
        }
      }catch{}
    }, 4000);
  }catch(e){toast(e.message);}
};

window.viewDeliveryHistory=async id=>{try{const d=await api(`/deliveries/${id}/history`);openModal(`<h2>Delivery Tracking (${escapeHtml(d.current_status)})</h2>${d.history.length?d.history.map(h=>`<div class="cart-line"><div><b>${escapeHtml(h.status)}</b><small style="display:block;color:var(--muted)">${escapeHtml(h.note||"")}</small></div><small>${new Date(h.created_at).toLocaleString()}</small></div>`).join(""):'<p>No tracking events yet.</p>'}`);}catch(e){toast(e.message);}};
window.updateStatus=async id=>{const sel=$(`#status-${id}`);if(!sel)return;const status=sel.value;let note=null;if(status==="cancelled"){note=prompt("Reason for cancelling (the buyer will see this):","");if(note===null)return;}try{await api(`/orders/${id}/status`,{method:"PATCH",body:JSON.stringify({status,note})});toast("Order status updated.");loadOrders();}catch(e){toast(e.message);}};
window.scheduleDelivery=id=>{openModal(`<h2>Manage Delivery</h2><form id="deliveryForm"><div class="field"><label>Delivery provider</label><select name="provider" id="providerSelect"><option value="captain">FarmBridge Captain (location-based dispatch)</option><option value="own_vehicle">Own vehicle</option></select></div><div id="ownVehicleFields" style="display:none"><div class="field"><label>Vehicle details</label><input name="vehicle_details" placeholder="Vehicle number / type"></div><div class="field"><label>Driver name</label><input name="driver_name"></div><div class="field"><label>Driver mobile</label><input name="driver_mobile"></div></div><div class="field"><label>Scheduled date and time</label><input name="scheduled_at" type="datetime-local"></div><div class="field"><label>Tracking note</label><input name="tracking_note" placeholder="e.g. Ready for captain pickup"></div><button class="btn btn-primary form-submit">Save & Dispatch</button></form><div class="notice">Choosing FarmBridge Captain sends push and dashboard requests to nearby online captains.</div>`);
 $("#providerSelect").onchange=e=>{$("#ownVehicleFields").style.display=e.target.value==="own_vehicle"?"block":"none";};
 $("#deliveryForm").onsubmit=async e=>{e.preventDefault();try{const res=await api(`/deliveries/${id}`,{method:"PATCH",body:JSON.stringify(Object.fromEntries(new FormData(e.target).entries()))});$("#modalRoot").innerHTML="";toast(res.message || "Delivery updated.");loadOrders();}catch(err){toast(err.message);}};
};

async function init(){
 initThemeToggle();
 try{const d=await api("/auth/me");currentUser=d.user;}catch{}
 renderNav();
 if($("#brandHomeLink")) $("#brandHomeLink").onclick=e=>{e.preventDefault();currentUser?renderDashboard():renderAuthPage("login");};
 if(currentUser && currentUser.role!=="captain"){
   renderDashboard();
 }else{
   renderAuthPage("login");
 }
 document.querySelectorAll('.topbar nav a[href^="#"], .footer-links a[href^="#"]').forEach(a=>{
   a.onclick=e=>{
     e.preventDefault();
     const targetId=a.getAttribute("href");
     if(!$("#landingTemplate")) return;
     if(!$(targetId)) renderLanding();
     const el=$(targetId);
     if(el) el.scrollIntoView({behavior:"smooth"});
   };
 });
 await loadProducts();
}
init();
