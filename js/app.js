/* Gestión de Tareas — Etapa 1: usuarios, tareas, estados, categorías e historial. */
(() => {
  "use strict";

  // Si se llega desde el enlace de "olvidé mi contraseña", se detecta ANTES de que Supabase limpie la dirección.
  const hashInicial = location.hash;
  let recuperando = /type=recovery/.test(hashInicial);
  const errorEnlace = /error_code=otp_expired|error=access_denied/.test(hashInicial);

  const sb = window.supabase.createClient(window.APP_CONFIG.SUPABASE_URL, window.APP_CONFIG.SUPABASE_KEY);

  // ---------- Constantes ----------
  const ESTADOS = [
    ["pendiente", "Pendiente"],
    ["en_proceso", "En proceso"],
    ["en_espera", "En espera de respuesta"],
    ["realizado", "Realizado"],
  ];
  const PRIORIDADES = [["baja", "Baja"], ["normal", "Normal"], ["alta", "Alta"], ["urgente", "Urgente"]];
  const nombreEstado = Object.fromEntries(ESTADOS);
  const nombrePrio = Object.fromEntries(PRIORIDADES);
  const DIAS_PROXIMO = 2; // "próxima a vencer" = vence hoy o en los próximos 2 días

  // ---------- Estado de la app ----------
  const S = {
    session: null, yo: null,
    perfiles: [], categorias: [], tareas: [], eventos: [], alertas: [],
    // Cada pantalla recuerda sus propios filtros (un filtro puesto en Equipo no esconde nada en Mi día)
    filtrosPor: Object.fromEntries(["todas", "mias", "realizadas"].map((k) => [k, { q: "", estado: "", responsable: "", categoria: "", prioridad: "", venc: "" }])),
    orden: (() => { try { return localStorage.getItem("orden") || "nuevas"; } catch { return "nuevas"; } })(),
    vista: (() => { try { return localStorage.getItem("vista") || "prioridad"; } catch { return "prioridad"; } })(),
    plegadas: (() => { try { return new Set(JSON.parse(localStorage.getItem("plegadas") || "[]")); } catch { return new Set(); } })(),
  };

  // ---------- Utilidades ----------
  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const hoyISO = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  const sumarDias = (iso, n) => { const d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  const fFecha = (iso) => iso ? new Date(iso + "T12:00:00").toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit", year: "numeric" }) : "";
  const horaActual = () => { const d = new Date(); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
  const fHora = (h) => (h ? " " + h.slice(0, 5) + " h" : "");
  const fFechaHora = (ts) => ts ? new Date(ts).toLocaleString("es-AR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
  const perfil = (id) => S.perfiles.find((p) => p.id === id);
  const nombre = (id) => (id ? (perfil(id)?.full_name || "Usuario") : "Sin asignar");
  const categoria = (id) => S.categorias.find((c) => c.id === id);
  const miembrosActivos = () => S.perfiles.filter((p) => p.active).sort((a, b) => a.full_name.localeCompare(b.full_name));

  function vencimiento(t) {
    if (!t.due_date || t.status === "realizado") return null;
    const hoy = hoyISO();
    if (t.due_date < hoy) return "vencida";
    if (t.due_date === hoy && t.due_time && t.due_time.slice(0, 5) <= horaActual()) return "vencida";
    if (t.due_date <= sumarDias(hoy, DIAS_PROXIMO)) return "proxima";
    return "ok";
  }

  let toastTimer;
  function toast(msg, error = false, ms = 3200) {
    const el = $("#toast");
    el.textContent = msg; el.className = "toast show" + (error ? " error" : "");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (el.className = "toast"), ms);
  }
  function errorMsg(e) {
    const m = e?.message || String(e);
    if (/Invalid login credentials/i.test(m)) return "Correo o contraseña incorrectos.";
    if (/Email not confirmed/i.test(m)) return "Tenés que confirmar tu correo antes de ingresar (revisá tu bandeja de entrada).";
    if (/already registered/i.test(m)) return "Ese correo ya tiene una cuenta. Probá ingresar.";
    if (/row-level security/i.test(m)) return "No tenés permiso para hacer esto.";
    if (/Failed to fetch/i.test(m)) return "Sin conexión con el servidor. Revisá tu internet.";
    if (/rate limit|too many/i.test(m)) return "Se alcanzó el límite de correos por hora. Probá más tarde o pedile al administrador una contraseña temporal.";
    if (/should be different/i.test(m)) return "La contraseña nueva tiene que ser distinta de la anterior.";
    if (/at least|weak|short/i.test(m)) return "La contraseña es muy corta o débil. Usá al menos 8 caracteres.";
    return m;
  }

  // ---------- Acceso ----------
  let modoRegistro = false;
  function mostrar(id) {
    ["#pantalla-login", "#pantalla-olvide", "#pantalla-nueva-clave", "#pantalla-pendiente", "#app"].forEach((s) => $(s).classList.toggle("hidden", s !== id));
  }

  $("#toggle-registro").addEventListener("click", () => {
    modoRegistro = !modoRegistro;
    $("#login-titulo").textContent = modoRegistro ? "Crear cuenta" : "Ingresar";
    $("#btn-login").textContent = modoRegistro ? "Crear cuenta" : "Ingresar";
    $("#campo-nombre").classList.toggle("hidden", !modoRegistro);
    $("#form-login [name=nombre]").required = modoRegistro;
    $("#toggle-registro").textContent = modoRegistro ? "¿Ya tenés cuenta? Ingresá" : "¿No tenés cuenta? Registrate";
    $("#login-msg").textContent = "";
  });

  $("#form-login").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const f = new FormData(ev.target);
    const msg = $("#login-msg"); msg.className = "login-msg"; msg.textContent = "";
    const btn = $("#btn-login"); btn.disabled = true;
    try {
      if (modoRegistro) {
        const { data, error } = await sb.auth.signUp({
          email: f.get("email").trim(), password: f.get("password"),
          options: { data: { full_name: f.get("nombre").trim() } },
        });
        if (error) throw error;
        if (!data.session) {
          msg.className = "login-msg ok";
          msg.textContent = "Cuenta creada. Revisá tu correo para confirmarla y después ingresá.";
        }
      } else {
        const { error } = await sb.auth.signInWithPassword({ email: f.get("email").trim(), password: f.get("password") });
        if (error) throw error;
      }
    } catch (e) { msg.textContent = errorMsg(e); }
    finally { btn.disabled = false; }
  });

  document.addEventListener("click", async (ev) => {
    if (ev.target.closest("[data-accion=salir]")) { await sb.auth.signOut(); }
  });
  $("#btn-recargar-pend").addEventListener("click", () => iniciarSesion(S.session));

  // ---------- Olvidé mi contraseña ----------
  $("#btn-olvide").addEventListener("click", () => {
    $("#form-olvide").email.value = $("#form-login").email.value;
    $("#olvide-msg").textContent = ""; mostrar("#pantalla-olvide");
  });
  $("#volver-login").addEventListener("click", () => mostrar("#pantalla-login"));
  $("#form-olvide").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const msg = $("#olvide-msg"); msg.className = "login-msg"; msg.textContent = "";
    const btn = ev.target.querySelector("[type=submit]"); btn.disabled = true;
    const { error } = await sb.auth.resetPasswordForEmail(ev.target.email.value.trim(), {
      redirectTo: location.origin + location.pathname,
    });
    btn.disabled = false;
    if (error) { msg.textContent = errorMsg(error); return; }
    msg.className = "login-msg ok";
    msg.textContent = "Si el correo está registrado, en unos minutos te llega un enlace. Revisá también la carpeta de spam.";
  });
  $("#form-nueva-clave").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const f = ev.target, msg = $("#nueva-clave-msg");
    msg.className = "login-msg";
    if (f.p1.value !== f.p2.value) { msg.textContent = "Las contraseñas no coinciden."; return; }
    const { error } = await sb.auth.updateUser({ password: f.p1.value });
    if (error) { msg.textContent = errorMsg(error); return; }
    recuperando = false; f.reset();
    history.replaceState(null, "", location.pathname + "#/mi-dia");
    const { data } = await sb.auth.getSession();
    toast("Contraseña actualizada");
    if (data.session) iniciarSesion(data.session); else mostrar("#pantalla-login");
  });
  if (errorEnlace) {
    history.replaceState(null, "", location.pathname);
    setTimeout(() => { mostrar("#pantalla-olvide"); $("#olvide-msg").textContent = "El enlace venció o ya se usó. Pedí uno nuevo."; }, 0);
  }

  // ---------- Cambiar mi contraseña (estando adentro) ----------
  $("#btn-mi-clave").addEventListener("click", () => {
    const m = $("#modal");
    S.tareaAbierta = null;
    m.innerHTML = `
      <div class="modal-head"><strong>Cambiar mi contraseña</strong><button class="icon-btn" id="m-cerrar" aria-label="Cerrar">✕</button></div>
      <form class="modal-body" id="form-mi-clave" style="max-width:420px">
        <label>Nueva contraseña<input name="p1" type="password" required minlength="8" autocomplete="new-password"></label>
        <label>Repetila<input name="p2" type="password" required minlength="8" autocomplete="new-password"></label>
        <div class="acciones"><button class="btn primary" type="submit">Guardar</button></div>
      </form>`;
    m.showModal();
    $("#m-cerrar").onclick = () => m.close();
    $("#form-mi-clave").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const f = ev.target;
      if (f.p1.value !== f.p2.value) { toast("Las contraseñas no coinciden", true); return; }
      const { error } = await sb.auth.updateUser({ password: f.p1.value });
      if (error) { toast(errorMsg(error), true); return; }
      m.close(); toast("Contraseña cambiada");
    });
  });

  sb.auth.onAuthStateChange((evento, session) => {
    if (evento === "PASSWORD_RECOVERY" || (recuperando && session)) {
      recuperando = true; S.session = session; mostrar("#pantalla-nueva-clave"); return;
    }
    if (evento === "SIGNED_OUT" || !session) { S.session = null; S.yo = null; detenerTiempoReal(); mostrar("#pantalla-login"); return; }
    if (evento === "SIGNED_IN" || evento === "INITIAL_SESSION") {
      if (S.session?.user?.id === session.user.id && S.yo) { S.session = session; return; }
      setTimeout(() => iniciarSesion(session), 0); // fuera del callback, como recomienda Supabase
    }
  });

  async function iniciarSesion(session) {
    S.session = session;
    const { data: yo, error } = await sb.from("profiles").select("*").eq("id", session.user.id).maybeSingle();
    if (error) { toast(errorMsg(error), true); return; }
    if (!yo || !yo.active) { S.yo = yo; mostrar("#pantalla-pendiente"); return; }
    S.yo = yo;
    $("#user-name").textContent = yo.full_name;
    document.querySelectorAll(".admin-only").forEach((el) => el.classList.toggle("hidden", yo.role !== "admin"));
    mostrar("#app");
    await cargarTodo();
    iniciarTiempoReal();
    router();
  }

  // ---------- Datos ----------
  async function cargarTodo() {
    const [p, c, t, e, n] = await Promise.all([
      sb.from("profiles").select("*").order("full_name"),
      sb.from("categories").select("*").order("sort_order").order("name"),
      sb.from("tasks").select("*").order("created_at", { ascending: false }).limit(5000),
      sb.from("task_events").select("*").order("created_at", { ascending: false }).limit(15),
      sb.from("notifications").select("*").eq("user_id", S.yo.id).order("created_at", { ascending: false }).limit(100),
    ]);
    for (const r of [p, c, t, e, n]) if (r.error) { toast(errorMsg(r.error), true); return; }
    S.perfiles = p.data; S.categorias = c.data; S.tareas = t.data; S.eventos = e.data; S.alertas = n.data;
    S.yo = S.perfiles.find((x) => x.id === S.yo.id) || S.yo;
    actualizarBadges();
  }

  let canal, recargaTimer;
  function iniciarTiempoReal() {
    detenerTiempoReal();
    canal = sb.channel("cambios")
      .on("postgres_changes", { event: "*", schema: "public", table: "tasks" }, programarRecarga)
      .on("postgres_changes", { event: "*", schema: "public", table: "task_events" }, programarRecarga)
      .on("postgres_changes", { event: "*", schema: "public", table: "profiles" }, programarRecarga)
      .on("postgres_changes", { event: "*", schema: "public", table: "categories" }, programarRecarga)
      .on("postgres_changes", { event: "*", schema: "public", table: "task_comments" }, programarRecarga)
      .on("postgres_changes", { event: "*", schema: "public", table: "task_attachments" }, programarRecarga)
      .on("postgres_changes", { event: "*", schema: "public", table: "notifications", filter: `user_id=eq.${S.yo.id}` }, (cambio) => {
        if (cambio.eventType === "INSERT") toast("🔔 " + cambio.new.message, false, 7000);
        programarRecarga();
      })
      .subscribe();
  }
  function detenerTiempoReal() { if (canal) { sb.removeChannel(canal); canal = null; } }
  // Cada 5 minutos se recargan los datos: así una tarea pasa a "vencida" a su hora
  // aunque nadie toque nada (y se recupera cualquier cambio en vivo que se haya perdido).
  setInterval(() => { if (S.yo?.active && document.visibilityState === "visible") programarRecarga(); }, 5 * 60 * 1000);
  // Cada minuto se recalcula qué está vencido (con la hora), sin pedir datos al servidor.
  setInterval(() => {
    if (!S.yo?.active) return;
    actualizarBadges();
    const ruta = location.hash.replace(/^#\//, "").split(/[/?]/)[0] || "inicio";
    const activo = document.activeElement;
    const escribiendo = activo && /INPUT|TEXTAREA|SELECT/.test(activo.tagName);
    if (!escribiendo && !$("#modal").open && ["mi-dia", "equipo"].includes(ruta)) router(true);
  }, 60 * 1000);
  function programarRecarga() {
    clearTimeout(recargaTimer);
    recargaTimer = setTimeout(async () => {
      await cargarTodo();
      // No redibujar si el usuario está escribiendo en un formulario
      const activo = document.activeElement;
      const escribiendo = activo && /INPUT|TEXTAREA|SELECT/.test(activo.tagName) && !activo.classList.contains("estado-select") && activo.type !== "search";
      if (!escribiendo) router(true);
    }, 400);
  }

  function actualizarBadges() {
    const vencidas = recordatoriosVencidos().length;
    $("#badge-midia").textContent = vencidas || "";
    const avisos = S.alertas.filter((a) => !a.read_at).length;
    $("#badge-alertas").textContent = avisos || "";
    $("#badge-avisos-menu").textContent = avisos || "";
    document.title = (vencidas ? `(${vencidas}) ` : "") + "Gestión de Tareas";
    const pend = S.perfiles.filter((p) => !p.active).length;
    $("#badge-pend").textContent = S.yo?.role === "admin" && pend ? pend : "";
  }

  // ---------- Navegación ----------
  window.addEventListener("hashchange", () => router());
  $("#menu-toggle").addEventListener("click", () => $("#sidebar").classList.toggle("abierto"));

  function router(soloRedibujar = false) {
    if (!S.yo?.active) return;
    const [ruta, param] = (location.hash.replace(/^#\//, "").split("?")[0] || "mi-dia").split("/");
    // Las direcciones viejas siguen funcionando: llevan al lugar nuevo (conservando filtros)
    const ALIAS = { inicio: "mi-dia", mias: "mi-dia", alertas: "mi-dia", todas: "equipo" };
    if (ALIAS[ruta]) {
      const q = location.hash.includes("?") ? "?" + location.hash.split("?")[1] : "";
      location.replace("#/" + ALIAS[ruta] + q);
      return;
    }
    const marcada = ruta === "tarea" ? "mi-dia" : ruta;
    document.querySelectorAll(".sidebar a").forEach((a) => a.classList.toggle("activo", a.dataset.ruta === marcada));
    $("#sidebar").classList.remove("abierto");
    if (!soloRedibujar && !$("#modal").open) S.selector = null;
    const vistas = { "mi-dia": vistaMiDia, equipo: () => vistaLista("todas"), realizadas: () => vistaLista("realizadas"), nueva: vistaNueva, avisos: vistaAvisos, usuarios: vistaUsuarios, categorias: vistaCategorias };
    if (ruta === "nueva" && soloRedibujar) return; // no borrar lo que se está escribiendo
    (vistas[ruta] || vistaMiDia)();
    if (ruta === "tarea" && param && !soloRedibujar) abrirTarea(Number(param));
    if ($("#modal").open && soloRedibujar && S.tareaAbierta) refrescarActividad(S.tareaAbierta);
  }

  // ---------- Contadores del equipo (antes en Inicio; mismo cálculo) ----------
  function htmlContadores() {
    const abiertas = S.tareas.filter((t) => t.status !== "realizado");
    const cuenta = (fn) => S.tareas.filter(fn).length;
    const hace7 = Date.now() - 7 * 864e5;
    const realizadasRecientes = S.tareas.filter((t) => t.status === "realizado" && new Date(t.completed_at) > hace7);
    const vencidas = abiertas.filter((t) => vencimiento(t) === "vencida");
    const proximas = abiertas.filter((t) => vencimiento(t) === "proxima");
    const stat = (cls, n, l, href) => `<a class="stat ${cls}" href="${href}"><div class="n">${n}</div><div class="l">${l}</div></a>`;
    return `
      <div class="stats" aria-label="Contadores del equipo">
        ${stat("pendiente", cuenta((t) => t.status === "pendiente"), "Pendientes", "#/equipo?estado=pendiente")}
        ${stat("en_proceso", cuenta((t) => t.status === "en_proceso"), "En proceso", "#/equipo?estado=en_proceso")}
        ${stat("en_espera", cuenta((t) => t.status === "en_espera"), "En espera de respuesta", "#/equipo?estado=en_espera")}
        ${stat("vencidas", vencidas.length, "Vencidas del equipo", "#/equipo?venc=vencida")}
        ${stat("proximas", proximas.length, "Próximas a vencer", "#/equipo?venc=proxima")}
        ${stat("realizado", realizadasRecientes.length, "Realizadas (7 días)", "#/realizadas")}
      </div>`;
  }

  // ---------- Mi día: vencidas (revisar sí o sí) + mis tareas abiertas ----------
  function vistaMiDia() {
    const venc = recordatoriosVencidos();
    vistaLista("mias", `
      <h1>Mi día</h1>
      <section class="bloque-vencidas">
        <h2>⚠ Vencidas — revisar sí o sí ${venc.length ? `<span class="grupo-n">${venc.length}</span>` : ""}</h2>
        <p class="meta">Tus tareas cuya fecha y hora límite ya pasó. Terminala o reprogramala: si la pasás para más adelante, desaparece y vuelve sola cuando llegue la nueva hora.</p>
        <div class="lista" id="mi-vencidas"></div>
      </section>`);
    pintarVencidas($("#mi-vencidas"), venc);
  }

  // ---------- Vista: listas ----------
  function leerFiltrosDeURL(F) {
    const qs = new URLSearchParams(location.hash.split("?")[1] || "");
    if ([...qs.keys()].length) {
      Object.keys(F).forEach((k) => (F[k] = qs.get(k) || ""));
      history.replaceState(null, "", location.hash.split("?")[0]);
    }
  }

  function vistaLista(tipo, antes = "") {
    const F = S.filtrosPor[tipo];
    if (location.hash.includes("?")) leerFiltrosDeURL(F);
    const rehacer = () => (tipo === "mias" ? vistaMiDia() : vistaLista(tipo));
    const encabezado = {
      todas: `<h1>Equipo</h1>${htmlContadores()}<h2 class="seccion">Todas las tareas</h2>`,
      mias: `<h2 class="seccion">Mis tareas abiertas</h2>`,
      realizadas: `<h1>Realizadas</h1>`,
    }[tipo];
    const nFiltros = ["estado", "responsable", "categoria", "prioridad", "venc"].filter((k) => F[k]).length;
    const opts = (arr, sel, vacio) => `<option value="">${vacio}</option>` + arr.map(([v, l]) => `<option value="${esc(v)}" ${String(sel) === String(v) ? "selected" : ""}>${esc(l)}</option>`).join("");

    $("#contenido").innerHTML = `${antes}
      ${encabezado}
      <div class="toolbar">
        <input type="search" id="f-q" placeholder="Buscar por título o descripción (proveedor, cliente, n.º de factura…)" value="${esc(F.q)}">
        ${tipo === "realizadas" ? "" : `<select id="f-orden" title="Orden">
          <option value="nuevas" ${S.orden === "nuevas" ? "selected" : ""}>Orden: más nuevas primero</option>
          <option value="urgencia" ${S.orden === "urgencia" ? "selected" : ""}>Orden: por urgencia</option>
        </select>`}
        ${tipo === "todas" ? `<select id="f-agrupar" title="Vista">
          <option value="prioridad" ${S.vista === "prioridad" ? "selected" : ""}>Vista: por prioridad</option>
          <option value="categoria" ${S.vista === "categoria" ? "selected" : ""}>Vista: por categoría</option>
          <option value="lista" ${S.vista === "lista" ? "selected" : ""}>Vista: lista simple</option>
        </select>` : ""}
        <details class="filtros" id="f-panel" ${S.filtrosAbiertos || nFiltros ? "open" : ""}>
          <summary class="btn sm">Filtros${nFiltros ? ` (${nFiltros})` : ""} ▾</summary>
          <div class="filtros-cuerpo">
        ${tipo === "realizadas" ? "" : `<select id="f-estado">${opts(ESTADOS.filter(([v]) => v !== "realizado"), F.estado, "Todos los estados abiertos")}</select>`}
        ${tipo === "mias" ? "" : `<select id="f-responsable">${opts([["__none", "Sin asignar"], ...miembrosActivos().map((p) => [p.id, p.full_name])], F.responsable, "Todos los responsables")}</select>`}
        <select id="f-categoria">${opts(S.categorias.map((c) => [c.id, c.name]), F.categoria, "Todas las categorías")}</select>
        <select id="f-prioridad">${opts(PRIORIDADES, F.prioridad, "Todas las prioridades")}</select>
        ${tipo === "realizadas" ? "" : `<select id="f-venc">${opts([["vencida", "Vencidas"], ["proxima", "Próximas a vencer"], ["sin", "Sin fecha límite"]], F.venc, "Cualquier vencimiento")}</select>`}
        ${Object.values(F).some(Boolean) ? '<button class="btn sm" id="f-limpiar">Limpiar filtros</button>' : ""}
          </div>
        </details>
      </div>
      <div class="lista" id="lista"></div>`;

    const pintar = () => {
      const q = F.q.trim().toLowerCase();
      let ts = S.tareas.filter((t) => (tipo === "realizadas" ? t.status === "realizado" : t.status !== "realizado"));
      if (tipo === "mias") {
        // En Mi día no se repiten abajo las que ya están arriba como vencidas
        const yaArriba = new Set(recordatoriosVencidos().map((t) => t.id));
        ts = ts.filter((t) => t.assigned_to === S.yo.id && !yaArriba.has(t.id));
      }
      if (q) ts = ts.filter((t) => (t.title + " " + t.description + " #" + t.id).toLowerCase().includes(q));
      if (F.estado && tipo !== "realizadas") ts = ts.filter((t) => t.status === F.estado);
      if (F.responsable && tipo !== "mias") ts = ts.filter((t) => (F.responsable === "__none" ? !t.assigned_to : t.assigned_to === F.responsable));
      if (F.categoria) ts = ts.filter((t) => String(t.category_id) === F.categoria);
      if (F.prioridad) ts = ts.filter((t) => t.priority === F.prioridad);
      if (F.venc === "sin") ts = ts.filter((t) => !t.due_date);
      else if (F.venc) ts = ts.filter((t) => vencimiento(t) === F.venc);
      if (tipo === "realizadas") ts.sort((a, b) => (b.completed_at || "").localeCompare(a.completed_at || ""));
      else if (S.orden === "urgencia") ts.sort(ordenAbiertas);
      else ts.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
      const vacio = tipo === "mias" ? "No tenés otras tareas abiertas asignadas." : "No hay tareas con estos filtros.";
      if (tipo === "todas" && S.vista !== "lista" && ts.length) pintarAgrupado($("#lista"), ts, S.vista);
      else pintarLista($("#lista"), ts, vacio);
    };
    const enlazar = (id, key) => { const el = $(id); if (el) el.addEventListener(el.type === "search" ? "input" : "change", () => { F[key] = el.value; if (key !== "q") rehacer(); else pintar(); }); };
    enlazar("#f-q", "q"); enlazar("#f-estado", "estado"); enlazar("#f-responsable", "responsable");
    enlazar("#f-categoria", "categoria"); enlazar("#f-prioridad", "prioridad"); enlazar("#f-venc", "venc");
    $("#f-agrupar")?.addEventListener("change", (ev) => {
      S.vista = ev.target.value;
      try { localStorage.setItem("vista", S.vista); } catch { /* sin almacenamiento */ }
      pintar();
    });
    $("#f-orden")?.addEventListener("change", (ev) => {
      S.orden = ev.target.value;
      try { localStorage.setItem("orden", S.orden); } catch { /* sin almacenamiento */ }
      pintar();
    });
    $("#f-limpiar")?.addEventListener("click", () => { Object.keys(F).forEach((k) => (F[k] = "")); rehacer(); });
    $("#f-panel")?.addEventListener("toggle", (ev) => { S.filtrosAbiertos = ev.target.open; });
    pintar();
  }

  // Agrupa las tareas (ya filtradas y ordenadas) por prioridad (Urgente → Baja) o por categoría.
  const COLOR_PRIO = { urgente: "#d92d20", alta: "#f79009", normal: "#1f6feb", baja: "#98a2b3" };
  function pintarAgrupado(cont, tareas, modo) {
    const base = modo === "prioridad"
      ? ["urgente", "alta", "normal", "baja"].map((pr) => ({ key: "p:" + pr, nombre: nombrePrio[pr], color: COLOR_PRIO[pr], de: (t) => t.priority === pr }))
      : [{ key: "sin", nombre: "Sin categoría", color: "#94a3b8", de: (t) => !t.category_id },
         ...S.categorias.map((c) => ({ key: String(c.id), nombre: c.name, color: c.color, de: (t) => t.category_id === c.id }))];
    const grupos = base.map((g) => ({ ...g, tareas: tareas.filter(g.de) })).filter((g) => g.tareas.length);
    cont.innerHTML = grupos.map((g) => {
      const plegada = S.plegadas.has(g.key) && !g.tareas.some((t) => t.id === S.resaltar);
      const vencidas = g.tareas.filter((t) => vencimiento(t) === "vencida").length;
      return `
        <section class="grupo-cat ${plegada ? "plegada" : ""}" data-key="${esc(g.key)}">
          <button class="grupo-cab" aria-expanded="${!plegada}">
            <span class="flecha">▾</span>
            <span class="dot" style="background:${esc(g.color)}"></span>
            <span class="grupo-nombre">${esc(g.nombre)}</span>
            <span class="grupo-n">${g.tareas.length}</span>
            ${vencidas ? `<span class="chip prio prio-urgente">${vencidas} vencida${vencidas > 1 ? "s" : ""}</span>` : ""}
          </button>
          <div class="lista grupo-lista"></div>
        </section>`;
    }).join("");
    cont.querySelectorAll(".grupo-cat").forEach((sec, i) => {
      pintarLista(sec.querySelector(".grupo-lista"), grupos[i].tareas, "");
      sec.querySelector(".grupo-cab").addEventListener("click", () => {
        const k = sec.dataset.key;
        if (S.plegadas.has(k)) S.plegadas.delete(k); else S.plegadas.add(k);
        sec.classList.toggle("plegada");
        sec.querySelector(".grupo-cab").setAttribute("aria-expanded", String(!S.plegadas.has(k)));
        try { localStorage.setItem("plegadas", JSON.stringify([...S.plegadas])); } catch { /* sin almacenamiento */ }
      });
    });
  }

  const pesoPrio = { urgente: 0, alta: 1, normal: 2, baja: 3 };
  function ordenAbiertas(a, b) {
    const va = { vencida: 0, proxima: 1 }[vencimiento(a)] ?? 2, vb = { vencida: 0, proxima: 1 }[vencimiento(b)] ?? 2;
    if (va !== vb) return va - vb;
    if (pesoPrio[a.priority] !== pesoPrio[b.priority]) return pesoPrio[a.priority] - pesoPrio[b.priority];
    if (a.due_date && b.due_date && (a.due_date !== b.due_date || (a.due_time || "") !== (b.due_time || "")))
      return (a.due_date + (a.due_time || "24")).localeCompare(b.due_date + (b.due_time || "24"));
    if (!!a.due_date !== !!b.due_date) return a.due_date ? -1 : 1;
    return b.created_at.localeCompare(a.created_at);
  }

  function pintarLista(cont, tareas, textoVacio) {
    if (!tareas.length) { cont.innerHTML = `<div class="vacio">${esc(textoVacio)}</div>`; return; }
    cont.innerHTML = tareas.map(htmlTarea).join("");
    cont.querySelectorAll(".tarea").forEach((el) => {
      const id = Number(el.dataset.id);
      el.addEventListener("click", (ev) => { if (!ev.target.closest(".estado-select, .editar-titulo, .input-titulo")) abrirTarea(id); });
      el.querySelector(".estado-select").addEventListener("change", (ev) => cambiarEstado(id, ev.target.value));
      el.querySelector(".editar-titulo").addEventListener("click", () => editarTituloEnLinea(el, id));
      if (id === S.resaltar) {
        el.classList.add("resaltada");
        setTimeout(() => el.scrollIntoView({ behavior: "smooth", block: "center" }), 50);
        setTimeout(() => { el.classList.remove("resaltada"); if (S.resaltar === id) S.resaltar = null; }, 3000);
      }
    });
  }

  function editarTituloEnLinea(el, id) {
    const t = S.tareas.find((x) => x.id === id);
    const span = el.querySelector(".titulo");
    if (!t || !span) return;
    const input = document.createElement("input");
    input.className = "input-titulo"; input.value = t.title; input.maxLength = 200;
    span.replaceWith(input);
    el.querySelector(".editar-titulo").hidden = true;
    input.focus(); input.select();
    let terminado = false;
    const cerrar = async (guardar) => {
      if (terminado) return; terminado = true;
      const nuevo = input.value.trim();
      if (guardar && nuevo && nuevo !== t.title) {
        const { error } = await sb.from("tasks").update({ title: nuevo }).eq("id", id);
        if (error) { toast(errorMsg(error), true); terminado = false; input.focus(); return; }
        t.title = nuevo; toast("Título actualizado");
      } else if (guardar && !nuevo) toast("El título no puede quedar vacío", true);
      const s2 = document.createElement("span"); s2.className = "titulo"; s2.textContent = t.title;
      input.replaceWith(s2);
      el.querySelector(".editar-titulo").hidden = false;
    };
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") { ev.preventDefault(); cerrar(true); }
      if (ev.key === "Escape") { ev.preventDefault(); cerrar(false); }
    });
    input.addEventListener("blur", () => cerrar(true));
  }

  function htmlTarea(t) {
    const cat = categoria(t.category_id);
    const v = vencimiento(t);
    const venc = t.due_date ? `<span class="venc ${v || ""}">${v === "vencida" ? "Vencida · " : v === "proxima" ? "Vence pronto · " : "Vence "}${fFecha(t.due_date)}${fHora(t.due_time)}</span>` : "";
    return `
      <div class="tarea prio-${t.priority} ${t.status}" data-id="${t.id}">
        <div class="prio-bar" title="Prioridad ${nombrePrio[t.priority]}"></div>
        <div>
          <div class="titulo-fila-tarea"><span class="titulo">${esc(t.title)}</span><button class="link editar-titulo" title="Editar título" aria-label="Editar título">✏️</button></div>
          <div class="meta">
            ${t.priority === "alta" || t.priority === "urgente" ? `<span class="chip prio prio-${t.priority}">${nombrePrio[t.priority]}</span>` : ""}
            ${cat ? `<span class="chip"><span class="dot" style="background:${esc(cat.color)}"></span>${esc(cat.name)}</span>` : ""}
            <span>👤 ${esc(nombre(t.assigned_to))}</span>
            ${venc}
            ${t.is_private ? '<span class="chip privada" title="Privada: solo creador, responsable y administrador">🔒 Privada</span>' : ""}
            <span>#${t.id}</span>
          </div>
        </div>
        <div class="lado">
          <select class="estado-select st-${t.status}" aria-label="Estado">
            ${ESTADOS.map(([v, l]) => `<option value="${v}" ${v === t.status ? "selected" : ""}>${l}</option>`).join("")}
          </select>
        </div>
      </div>`;
  }

  async function cambiarEstado(id, estado) {
    const { error } = await sb.from("tasks").update({ status: estado }).eq("id", id);
    if (error) { toast(errorMsg(error), true); return; }
    const t = S.tareas.find((x) => x.id === id); if (t) t.status = estado;
    toast(`Estado cambiado a "${nombreEstado[estado]}"`);
    await cargarTodo(); router(true);
  }

  // ---------- Formulario de tarea (crear / editar) ----------
  function htmlFormTarea(t = {}, completo = false) {
    const sel = (arr, val) => arr.map(([v, l]) => `<option value="${esc(v)}" ${String(val ?? "") === String(v) ? "selected" : ""}>${esc(l)}</option>`).join("");
    const cats = S.categorias.filter((c) => c.active || c.id === t.category_id).map((c) => [c.id, c.name]);
    return `
      <label>Título *<input name="title" required maxlength="200" value="${esc(t.title)}" placeholder="Ej.: Pedir cotización a proveedor X"></label>
      <div class="fila">
        <label>Responsable<select name="assigned_to">${sel([["", "Sin asignar"], ...miembrosActivos().map((p) => [p.id, p.full_name])], t.assigned_to)}</select></label>
        <label>Prioridad<select name="priority">${sel(PRIORIDADES, t.priority || "normal")}</select></label>
        <label>Categoría<select name="category_id">${sel([["", "Sin categoría"], ...cats], t.category_id)}</select></label>
      </div>
      ${(() => {
        const puedeCambiar = !t.id || t.created_by === S.yo.id || S.yo.role === "admin";
        return `<label class="check-privada${puedeCambiar ? "" : " deshabilitado"}">
          <input type="checkbox" name="is_private" ${t.is_private ? "checked" : ""} ${puedeCambiar ? "" : "disabled"}>
          <span>🔒 <strong>Privada</strong> — solo la ven quien la creó, el responsable y el administrador${puedeCambiar ? "" : " (solo quien la creó puede cambiar esto)"}</span>
        </label>`;
      })()}
      <div class="${completo ? "" : "hidden"}" id="mas-campos">
        <label>Descripción<textarea name="description" placeholder="Detalles, proveedor, cliente, número de factura…">${esc(t.description)}</textarea></label>
        <div class="fila">
          <label>Fecha límite<input type="date" name="due_date" value="${esc(t.due_date || "")}"></label>
          <label>Hora (opcional)<input type="time" name="due_time" value="${esc((t.due_time || "").slice(0, 5))}"></label>
          ${t.id ? `<label>Estado<select name="status">${sel(ESTADOS, t.status)}</select></label>` : ""}
        </div>
      </div>
      ${completo ? "" : '<button type="button" class="link mas-opciones" id="btn-mas">+ Descripción y fecha límite</button>'}`;
  }

  function datosForm(form) {
    const f = new FormData(form);
    const d = {
      title: f.get("title").trim(),
      assigned_to: f.get("assigned_to") || null,
      priority: f.get("priority"),
      description: (f.get("description") || "").trim(),
      category_id: f.get("category_id") ? Number(f.get("category_id")) : null,
      due_date: f.get("due_date") || null,
      due_time: (f.get("due_date") && f.get("due_time")) || null,
    };
    if (f.has("status")) d.status = f.get("status");
    const priv = form.querySelector("[name=is_private]");
    if (priv && !priv.disabled) d.is_private = priv.checked;
    return d;
  }

  function vistaNueva() {
    $("#contenido").innerHTML = `
      <h1>Crear tarea o aviso</h1>
      <form class="form-card" id="form-nueva">
        ${htmlFormTarea({}, false)}
        ${htmlZonaArchivos("n")}
        <div class="acciones">
          <button type="button" class="btn" onclick="history.back()">Cancelar</button>
          <button class="btn primary" type="submit">Crear</button>
        </div>
      </form>`;
    $("#btn-mas").addEventListener("click", (ev) => { $("#mas-campos").classList.remove("hidden"); ev.target.remove(); });
    $("#form-nueva [name=title]").focus();
    const sel = selectorArchivos("n", $("#form-nueva"));
    $("#form-nueva").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const btn = ev.submitter || ev.target.querySelector("[type=submit]");
      const archivos = sel.archivos();
      if (!validarArchivos(archivos)) return;
      btn.disabled = true; btn.textContent = archivos.length ? "Creando y subiendo archivos…" : "Creando…";
      const { data, error } = await sb.from("tasks").insert(datosForm(ev.target)).select().single();
      if (error) { btn.disabled = false; btn.textContent = "Crear"; toast(errorMsg(error), true); return; }
      const fallidos = await subirArchivos(data.id, archivos, null);
      btn.disabled = false;
      if (fallidos.length) toast(`La tarea se creó, pero no se pudieron subir: ${fallidos.join(", ")}`, true);
      else toast("Tarea creada");
      await cargarTodo();
      S.resaltar = data.id;
      location.hash = data.assigned_to === S.yo.id ? "#/mi-dia" : "#/equipo";
    });
  }

  // ---------- Archivos ----------
  const MAX_MB = 10;
  const BUCKET = "adjuntos";
  const fTamano = (b) => b < 1024 * 1024 ? Math.max(1, Math.round(b / 1024)) + " KB" : (b / 1048576).toFixed(1) + " MB";
  const nombreSeguro = (n) => n.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9._-]+/g, "_").slice(-80) || "archivo";

  const esImagen = (a) => /^image\/(png|jpe?g|gif|webp|bmp)$/i.test(a.mime_type || a.type || "");

  // Reduce capturas y fotos pesadas para no gastar el espacio gratuito (1 GB).
  async function optimizarImagen(f) {
    if (!/^image\/(png|jpe?g|webp|bmp)$/i.test(f.type) || f.size < 700 * 1024) return f;
    try {
      const bmp = await createImageBitmap(f);
      const escala = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
      const cv = document.createElement("canvas");
      cv.width = Math.round(bmp.width * escala); cv.height = Math.round(bmp.height * escala);
      const ctx = cv.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
      const blob = await new Promise((r) => cv.toBlob(r, "image/jpeg", 0.85));
      if (!blob || blob.size >= f.size) return f;
      return new File([blob], f.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
    } catch { return f; }
  }

  function htmlZonaArchivos(pref) {
    return `
      <div class="zona-archivos" id="${pref}-zona">
        <div class="chips" id="${pref}-chips"></div>
        <label class="btn sm adjuntar">📎 Adjuntar archivos<input type="file" name="archivos" multiple hidden></label>
        <span class="meta pista">o pegá una imagen o recorte con <strong>Ctrl+V</strong>, o arrastrá archivos acá</span>
      </div>`;
  }

  // Maneja los archivos elegidos, pegados (Ctrl+V) o arrastrados de un formulario.
  function selectorArchivos(pref, form) {
    let lista = [];
    const chips = $(`#${pref}-chips`, form);
    const input = form.querySelector("input[type=file]");
    const pintar = () => {
      chips.innerHTML = lista.map((f, i) => `
        <span class="chip-archivo">
          ${f.type.startsWith("image/") ? `<img src="${f._vista}" alt="">` : "📄"}
          <span class="n">${esc(f.name)}</span><span class="cuando">${fTamano(f.size)}</span>
          <button type="button" class="link" data-i="${i}" title="Quitar">✕</button>
        </span>`).join("");
      chips.querySelectorAll("button").forEach((b) => (b.onclick = () => { URL.revokeObjectURL(lista[b.dataset.i]._vista); lista.splice(Number(b.dataset.i), 1); pintar(); }));
    };
    const agregar = async (files, pegado = false) => {
      for (let f of files) {
        if (pegado && f.type.startsWith("image/")) {
          const ts = new Date().toLocaleString("sv").replace(/[: ]/g, "-");
          f = new File([f], `recorte-${ts}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`, { type: f.type });
        }
        f = await optimizarImagen(f);
        if (f.type.startsWith("image/")) f._vista = URL.createObjectURL(f);
        lista.push(f);
      }
      pintar();
    };
    input.addEventListener("change", () => { agregar([...input.files]); input.value = ""; });
    form.addEventListener("dragover", (e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); form.classList.add("arrastrando"); } });
    form.addEventListener("dragleave", (e) => { if (!form.contains(e.relatedTarget)) form.classList.remove("arrastrando"); });
    form.addEventListener("drop", (e) => { if (!e.dataTransfer.files.length) return; e.preventDefault(); form.classList.remove("arrastrando"); agregar([...e.dataTransfer.files]); });
    const sel = {
      archivos: () => [...lista],
      limpiar: () => { lista.forEach((f) => f._vista && URL.revokeObjectURL(f._vista)); lista = []; pintar(); },
      pegar: (files) => agregar(files, true),
    };
    S.selector = sel;
    if (pref === "n") S.selectorNueva = sel;
    return sel;
  }

  // Ctrl+V en cualquier parte: si el portapapeles trae una imagen o archivo, se adjunta.
  document.addEventListener("paste", (e) => {
    if (!S.selector || !e.clipboardData) return;
    const files = [...e.clipboardData.items].filter((i) => i.kind === "file").map((i) => i.getAsFile()).filter(Boolean);
    const traeTexto = [...e.clipboardData.types].includes("text/plain");
    if (!files.length || traeTexto) return; // si es texto, se pega normal
    e.preventDefault();
    S.selector.pegar(files);
    toast(files.length > 1 ? `${files.length} imágenes agregadas` : "Imagen agregada");
  });

  function validarArchivos(archivos) {
    const grandes = archivos.filter((f) => f.size > MAX_MB * 1048576);
    if (grandes.length) { toast(`Superan ${MAX_MB} MB: ${grandes.map((f) => f.name).join(", ")}`, true); return false; }
    return true;
  }

  // Sube cada archivo a la carpeta de la tarea y lo registra. Devuelve los nombres que fallaron.
  async function subirArchivos(taskId, archivos, commentId) {
    const fallidos = [];
    for (const f of archivos) {
      const ruta = `${taskId}/${crypto.randomUUID()}-${nombreSeguro(f.name)}`;
      const up = await sb.storage.from(BUCKET).upload(ruta, f, { contentType: f.type || "application/octet-stream" });
      if (up.error) { console.error(up.error); fallidos.push(f.name); continue; }
      const { error } = await sb.from("task_attachments").insert({
        task_id: taskId, comment_id: commentId, file_name: f.name, storage_path: ruta, size_bytes: f.size, mime_type: f.type || "",
      });
      if (error) { console.error(error); await sb.storage.from(BUCKET).remove([ruta]); fallidos.push(f.name); }
    }
    return fallidos;
  }

  async function descargarAdjunto(a) {
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(a.storage_path, 120, { download: a.file_name });
    if (error) { toast(errorMsg(error), true); return; }
    window.open(data.signedUrl, "_blank", "noopener");
  }

  async function borrarAdjuntos(lista) {
    if (!lista.length) return true;
    const { data, error } = await sb.from("task_attachments").delete().in("id", lista.map((a) => a.id)).select("storage_path");
    if (error) { toast(errorMsg(error), true); return false; }
    if (data.length < lista.length) { toast("Solo podés borrar archivos que subiste vos.", true); }
    if (data.length) await sb.storage.from(BUCKET).remove(data.map((d) => d.storage_path));
    return true;
  }

  // ---------- Detalle de tarea (ventana) ----------
  async function abrirTarea(id) {
    const t = S.tareas.find((x) => x.id === id);
    if (!t) { toast("No se encontró la tarea #" + id, true); return; }
    S.tareaAbierta = id;
    marcarLeidas(S.alertas.filter((a) => a.task_id === id && !a.read_at).map((a) => a.id));
    const m = $("#modal");
    m.innerHTML = `
      <div class="modal-head"><strong>Tarea #${t.id} · ${esc(t.title)}</strong><button class="icon-btn" id="m-cerrar" aria-label="Cerrar">✕</button></div>
      <div class="modal-body">
        <div class="grid2">
          <form id="form-editar">
            ${htmlFormTarea(t, true)}
            <div class="acciones">
              ${S.yo.role === "admin" ? '<button type="button" class="btn danger" id="m-borrar">Eliminar</button>' : ""}
              <button class="btn primary" type="submit">Guardar cambios</button>
            </div>
            <p class="meta">Creada por <strong>${esc(nombre(t.created_by))}</strong> el ${fFechaHora(t.created_at)}</p>
            ${t.completed_at ? `<p class="meta">Realizada por <strong>${esc(nombre(t.completed_by))}</strong> el ${fFechaHora(t.completed_at)}</p>` : ""}
          </form>
          <div>
            <form id="form-comentario" class="composer">
              <textarea name="body" placeholder="Escribí una novedad: se envió el correo, llegó la respuesta, se pagó…"></textarea>
              <div class="chips" id="c-chips"></div>
              <div class="composer-acciones">
                <label class="btn sm adjuntar">📎 Adjuntar<input type="file" name="archivos" multiple hidden></label>
                <span class="meta pista">o pegá una captura con Ctrl+V</span>
                <button class="btn primary sm" type="submit">Comentar</button>
              </div>
            </form>
            <div id="m-archivos"></div>
            <div class="titulo-actividad"><h2>Comentarios</h2><button class="link" id="m-ver-cambios"></button></div>
            <ul class="historial" id="m-actividad"><li class="cuando">Cargando…</li></ul>
          </div>
        </div>
      </div>`;
    if (!m.open) m.showModal();
    $("#m-cerrar").onclick = () => m.close();

    $("#form-editar").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const d = datosForm(ev.target);
      if (!d.title) { toast("El título es obligatorio", true); return; }
      const { error } = await sb.from("tasks").update(d).eq("id", id);
      if (error) { toast(errorMsg(error), true); return; }
      toast("Cambios guardados"); m.close(); await cargarTodo(); router(true);
    });
    $("#m-borrar")?.addEventListener("click", async () => {
      if (!confirm("¿Eliminar definitivamente esta tarea, sus comentarios y sus archivos? Si ya está resuelta, mejor marcala como Realizada.")) return;
      const { data: adj } = await sb.from("task_attachments").select("storage_path").eq("task_id", id);
      const { error } = await sb.from("tasks").delete().eq("id", id);
      if (error) { toast(errorMsg(error), true); return; }
      if (adj?.length) await sb.storage.from(BUCKET).remove(adj.map((a) => a.storage_path));
      toast("Tarea eliminada"); m.close(); await cargarTodo(); router(true);
    });

    const fc = $("#form-comentario");
    const selC = selectorArchivos("c", fc);
    fc.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const body = fc.body.value.trim();
      const archivos = selC.archivos();
      if (!body && !archivos.length) { toast("Escribí algo o adjuntá un archivo", true); return; }
      if (!validarArchivos(archivos)) return;
      const btn = ev.submitter || ev.target.querySelector("[type=submit]"); btn.disabled = true; btn.textContent = archivos.length ? "Subiendo…" : "Enviando…";
      const { data: c, error } = await sb.from("task_comments").insert({ task_id: id, body }).select().single();
      if (error) { btn.disabled = false; btn.textContent = "Comentar"; toast(errorMsg(error), true); return; }
      const fallidos = await subirArchivos(id, archivos, c.id);
      btn.disabled = false; btn.textContent = "Comentar";
      fc.reset(); selC.limpiar();
      if (fallidos.length) toast(`No se pudieron subir: ${fallidos.join(", ")}`, true); else toast("Comentario agregado");
      refrescarActividad(id);
    });
    refrescarActividad(id);
  }
  $("#modal").addEventListener("close", () => {
    S.tareaAbierta = null;
    S.selector = location.hash.startsWith("#/nueva") ? S.selectorNueva : null;
    if (location.hash.startsWith("#/tarea")) history.replaceState(null, "", "#/mi-dia");
  });

  async function refrescarActividad(id) {
    const [ev, co, ad] = await Promise.all([
      sb.from("task_events").select("*").eq("task_id", id),
      sb.from("task_comments").select("*").eq("task_id", id),
      sb.from("task_attachments").select("*").eq("task_id", id).order("created_at"),
    ]);
    const ul = $("#m-actividad"); if (!ul || S.tareaAbierta !== id) return;
    const err = ev.error || co.error || ad.error;
    if (err) { ul.innerHTML = `<li>${esc(errorMsg(err))}</li>`; return; }

    const adjuntos = ad.data;
    // Miniaturas: enlaces temporales (1 hora) para las imágenes
    const imgs = adjuntos.filter(esImagen);
    const urls = {};
    if (imgs.length) {
      const { data } = await sb.storage.from(BUCKET).createSignedUrls(imgs.map((a) => a.storage_path), 3600);
      (data || []).forEach((u) => { if (u.signedUrl) urls[u.path] = u.signedUrl; });
    }
    if (S.tareaAbierta !== id) return;
    const puedeBorrar = (autor) => autor === S.yo.id || S.yo.role === "admin";
    const htmlAdj = (a, conMiniatura = false) => `
      ${conMiniatura && urls[a.storage_path] ? `<a href="${esc(urls[a.storage_path])}" target="_blank" rel="noopener" class="miniatura"><img src="${esc(urls[a.storage_path])}" alt="${esc(a.file_name)}" loading="lazy"></a>` : ""}
      <div class="adjunto">
        <button class="link a-bajar" data-id="${a.id}">${esImagen(a) ? "🖼️" : "📄"} ${esc(a.file_name)}</button>
        <span class="cuando">${fTamano(a.size_bytes)}</span>
        ${puedeBorrar(a.uploaded_by) ? `<button class="link a-borrar" data-id="${a.id}" title="Borrar archivo">✕</button>` : ""}
      </div>`;

    // Lista de todos los archivos de la tarea, arriba de la actividad
    $("#m-archivos").innerHTML = adjuntos.length
      ? `<div class="card archivos"><h2>Archivos (${adjuntos.length})</h2>${adjuntos.map((a) => htmlAdj(a)).join("")}</div>` : "";

    // Línea de tiempo: comentarios (con sus archivos) + cambios de la tarea + archivos sueltos
    const items = [
      ...co.data.map((c) => ({ when: c.created_at, html: `
        <li class="comentario">
          <div><strong>${esc(nombre(c.author))}</strong> comentó
            ${puedeBorrar(c.author) ? `<button class="link c-borrar" data-id="${c.id}" title="Borrar comentario">Borrar</button>` : ""}</div>
          ${c.body ? `<div class="cuerpo">${esc(c.body)}</div>` : ""}
          ${adjuntos.filter((a) => a.comment_id === c.id).map((a) => htmlAdj(a, true)).join("")}
          <div class="cuando">${fFechaHora(c.created_at)}</div>
        </li>` })),
      // Los cambios (fecha, estado, asignación…) se ocultan salvo que se pidan
      ...(S.verCambios ? ev.data.filter((e) => e.kind !== "comentario" && e.kind !== "adjunto").map((e) => ({ when: e.created_at, id: e.id, html: `<li class="cambio">${textoEvento(e)}<div class="cuando">${fFechaHora(e.created_at)}</div></li>` })) : []),
      // Archivos subidos sin comentario (por ejemplo, al crear la tarea)
      ...adjuntos.filter((a) => !a.comment_id).map((a) => ({ when: a.created_at, html: `<li><strong>${esc(nombre(a.uploaded_by))}</strong> adjuntó un archivo${htmlAdj(a, true)}<div class="cuando">${fFechaHora(a.created_at)}</div></li>` })),
    ].sort((a, b) => b.when.localeCompare(a.when) || (b.id || 0) - (a.id || 0));
    ul.innerHTML = items.map((i) => i.html).join("") || `<li class="cuando">${S.verCambios ? "Sin actividad." : "Todavía no hay comentarios."}</li>`;
    const nCambios = ev.data.filter((e) => e.kind !== "comentario" && e.kind !== "adjunto").length;
    const btnCambios = $("#m-ver-cambios");
    if (btnCambios) {
      btnCambios.textContent = nCambios ? (S.verCambios ? "Ocultar cambios" : `Mostrar cambios (${nCambios})`) : "";
      btnCambios.onclick = () => { S.verCambios = !S.verCambios; refrescarActividad(id); };
    }

    const porId = (aid) => adjuntos.find((a) => a.id === Number(aid));
    $("#modal").querySelectorAll(".a-bajar").forEach((b) => (b.onclick = () => descargarAdjunto(porId(b.dataset.id))));
    $("#modal").querySelectorAll(".a-borrar").forEach((b) => (b.onclick = async () => {
      const a = porId(b.dataset.id);
      if (!confirm(`¿Borrar el archivo "${a.file_name}"?`)) return;
      if (await borrarAdjuntos([a])) { toast("Archivo borrado"); refrescarActividad(id); }
    }));
    $("#modal").querySelectorAll(".c-borrar").forEach((b) => (b.onclick = async () => {
      const cid = Number(b.dataset.id);
      if (!confirm("¿Borrar este comentario y sus archivos?")) return;
      if (!(await borrarAdjuntos(adjuntos.filter((a) => a.comment_id === cid)))) return;
      const { error } = await sb.from("task_comments").delete().eq("id", cid);
      if (error) { toast(errorMsg(error), true); return; }
      toast("Comentario borrado"); refrescarActividad(id);
    }));
  }

  function textoEvento(e) {
    const quien = `<strong>${esc(nombre(e.actor))}</strong>`;
    const d = e.detail || {};
    switch (e.kind) {
      case "creada": return `${quien} creó la tarea${d.assigned_to ? ` y la asignó a ${esc(nombre(d.assigned_to))}` : ""}`;
      case "estado": return `${quien} cambió el estado: ${esc(nombreEstado[d.from])} → <strong>${esc(nombreEstado[d.to])}</strong>`;
      case "asignada": return d.to ? `${quien} asignó la tarea a <strong>${esc(nombre(d.to))}</strong>` : `${quien} dejó la tarea sin asignar`;
      case "editada": return `${quien} editó: ${esc((d.fields || []).join(", "))}`;
      case "comentario": return `${quien} comentó${d.excerpt ? `: “${esc(d.excerpt)}”` : " (con archivos)"}`;
      case "adjunto": return `${quien} adjuntó <strong>${esc(d.file_name)}</strong>`;
      default: return `${quien} ${esc(e.kind)}`;
    }
  }
  function htmlEventoGlobal(e) {
    const t = S.tareas.find((x) => x.id === e.task_id);
    return `<li>${textoEvento(e)} — <a href="#/tarea/${e.task_id}">${esc(t ? t.title : "#" + e.task_id)}</a><div class="cuando">${fFechaHora(e.created_at)}</div></li>`;
  }

  // ---------- Alertas: recordatorios vencidos ----------
  // Una tarea aparece acá cuando llega su fecha/hora límite y no está realizada.
  // Si se reprograma, desaparece y vuelve a aparecer sola cuando llega la nueva hora.
  // Son mías: las que tengo asignadas, o las que creé yo y no tienen responsable.
  const esMia = (t) => t.assigned_to === S.yo.id || (!t.assigned_to && t.created_by === S.yo.id);
  const recordatoriosVencidos = () => S.tareas
    .filter((t) => esMia(t) && vencimiento(t) === "vencida")
    .sort((a, b) => (a.due_date + (a.due_time || "00:00")).localeCompare(b.due_date + (b.due_time || "00:00")));
  const iconoAlerta = { asignada: "👤", comentario: "💬", realizada: "✅", por_vencer: "⏰", vencida: "⚠️" };

  async function marcarLeidas(ids) {
    if (!ids.length) return;
    const ahora = new Date().toISOString();
    S.alertas.forEach((a) => { if (ids.includes(a.id)) a.read_at = ahora; });
    actualizarBadges();
    const { error } = await sb.from("notifications").update({ read_at: ahora }).in("id", ids);
    if (error) toast(errorMsg(error), true);
  }

  // Calcula la nueva fecha/hora local para las opciones rápidas de "Reprogramar"
  function calcularReprogramacion(opcion, t) {
    const d = new Date();
    const hm = (x) => String(x.getHours()).padStart(2, "0") + ":" + String(x.getMinutes()).padStart(2, "0");
    const iso = (x) => { const y = new Date(x); y.setMinutes(y.getMinutes() - y.getTimezoneOffset()); return y.toISOString().slice(0, 10); };
    if (opcion === "1h") { d.setHours(d.getHours() + 1); return { due_date: iso(d), due_time: hm(d) }; }
    if (opcion === "3h") { d.setHours(d.getHours() + 3); return { due_date: iso(d), due_time: hm(d) }; }
    const hora = (t.due_time || "09:00").slice(0, 5);
    if (opcion === "manana") { d.setDate(d.getDate() + 1); return { due_date: iso(d), due_time: "09:00" }; }
    if (opcion === "3d") { d.setDate(d.getDate() + 3); return { due_date: iso(d), due_time: hora }; }
    if (opcion === "7d") { d.setDate(d.getDate() + 7); return { due_date: iso(d), due_time: hora }; }
    return null;
  }

  // Lista de vencidas con el botón "Reprogramar" (se usa en Mi día)
  function pintarVencidas(cont, vencidas) {
    pintarLista(cont, vencidas, "No tenés tareas vencidas. 👌");
    cont.querySelectorAll(".tarea").forEach((el) => {
      const id = Number(el.dataset.id);
      const sel = document.createElement("select");
      sel.className = "reprogramar"; sel.title = "Reprogramar";
      sel.innerHTML = `<option value="">⏰ Reprogramar…</option><option value="1h">En 1 hora</option><option value="3h">En 3 horas</option>
        <option value="manana">Mañana 9:00</option><option value="3d">En 3 días</option><option value="7d">En 1 semana</option><option value="otra">Otra fecha…</option>`;
      el.querySelector(".lado").prepend(sel);
      sel.addEventListener("click", (ev) => ev.stopPropagation());
      sel.addEventListener("change", async () => {
        const t = S.tareas.find((x) => x.id === id);
        if (sel.value === "otra") { sel.value = ""; abrirTarea(id); return; }
        const cambio = calcularReprogramacion(sel.value, t);
        if (!cambio) return;
        const { error } = await sb.from("tasks").update(cambio).eq("id", id);
        if (error) { toast(errorMsg(error), true); sel.value = ""; return; }
        Object.assign(t, cambio);
        toast(`Reprogramada para el ${fFecha(cambio.due_date)} a las ${cambio.due_time}`);
        actualizarBadges(); router(true);
      });
    });
  }

  // ---------- Avisos: asignaciones, comentarios, vencimientos… ----------
  function vistaAvisos() {
    const sinLeer = S.alertas.filter((a) => !a.read_at);
    $("#contenido").innerHTML = `
      <div class="titulo-fila">
        <h1>🔔 Avisos</h1>
        ${sinLeer.length ? `<button class="btn sm" id="av-todos">Marcar todos como leídos (${sinLeer.length})</button>` : ""}
      </div>
      <div class="lista">${S.alertas.map((a) => `
        <div class="alerta ${a.read_at ? "leida" : ""} k-${a.kind}" data-id="${a.id}" data-task="${a.task_id ?? ""}">
          <span class="ico">${iconoAlerta[a.kind] || "🔔"}</span>
          <div><div class="msg">${esc(a.message)}</div>
            <div class="cuando">${fFechaHora(a.created_at)}${a.actor ? " · " + esc(nombre(a.actor)) : ""}</div></div>
          ${a.read_at ? "" : '<span class="punto" title="Sin leer"></span>'}
        </div>`).join("") || '<div class="vacio">No hay avisos.</div>'}</div>
      <div class="card ajustes">
        <h2>Aviso previo</h2>
        <label style="margin:0">Avisarme antes de que venzan las tareas que tengo asignadas
          <select id="al-dias" style="max-width:260px">
            ${[[0, "el mismo día que vencen"], [1, "1 día antes"], [2, "2 días antes"], [3, "3 días antes"], [5, "5 días antes"], [7, "7 días antes"]]
              .map(([v, l]) => `<option value="${v}" ${S.yo.remind_days === v ? "selected" : ""}>${l}</option>`).join("")}
          </select>
        </label>
      </div>`;
    $("#av-todos")?.addEventListener("click", async () => { await marcarLeidas(sinLeer.map((a) => a.id)); vistaAvisos(); });
    document.querySelectorAll("#contenido .alerta").forEach((el) => el.addEventListener("click", async () => {
      await marcarLeidas([Number(el.dataset.id)]);
      if (el.dataset.task) abrirTarea(Number(el.dataset.task)); else vistaAvisos();
    }));
    $("#al-dias").addEventListener("change", async (ev) => {
      const dias = Number(ev.target.value);
      const { error } = await sb.from("profiles").update({ remind_days: dias }).eq("id", S.yo.id);
      if (error) { toast(errorMsg(error), true); return; }
      S.yo.remind_days = dias; toast("Preferencia guardada");
    });
  }

  // ---------- Admin: usuarios ----------
  function vistaUsuarios() {
    if (S.yo.role !== "admin") { location.hash = "#/mi-dia"; return; }
    const filas = [...S.perfiles].sort((a, b) => a.active - b.active || a.full_name.localeCompare(b.full_name)).map((p) => `
      <tr data-id="${p.id}">
        <td><input class="u-nombre" value="${esc(p.full_name)}"></td>
        <td>${esc(p.email)}</td>
        <td><select class="u-rol" ${p.id === S.yo.id ? "disabled" : ""}><option value="member" ${p.role === "member" ? "selected" : ""}>Integrante</option><option value="admin" ${p.role === "admin" ? "selected" : ""}>Administrador</option></select></td>
        <td>${p.id === S.yo.id ? "Activo (vos)" : `<label style="margin:0;display:flex;gap:6px;align-items:center;color:var(--text)"><input type="checkbox" class="u-activo" style="width:auto" ${p.active ? "checked" : ""}> ${p.active ? "Activo" : "<strong style='color:#b54708'>Pendiente</strong>"}</label>`}</td>
        <td style="white-space:nowrap"><button class="btn sm u-guardar">Guardar</button>
          ${p.id === S.yo.id ? "" : '<button class="btn sm u-clave" title="Generar una contraseña temporal">Nueva contraseña</button>'}</td>
      </tr>`).join("");
    $("#contenido").innerHTML = `
      <h1>Usuarios</h1>
      <p class="meta" style="margin-bottom:6px"><strong>Si alguien olvidó su contraseña:</strong> puede usar "¿Olvidaste tu contraseña?" en la pantalla de ingreso, o vos le generás una temporal con "Nueva contraseña" y se la pasás por WhatsApp. Después la cambia con el ícono 🔑 de arriba.</p>
      <p class="meta" style="margin-bottom:14px">Cada integrante se registra desde la pantalla de ingreso con "Registrate". Después aparece acá como <strong>Pendiente</strong>: tildá "Activo" y guardá para darle acceso. Para quitarle el acceso a alguien, destildá "Activo".</p>
      <div class="tabla-scroll"><table>
        <thead><tr><th>Nombre</th><th>Correo</th><th>Rol</th><th>Acceso</th><th></th></tr></thead>
        <tbody>${filas}</tbody>
      </table></div>`;
    document.querySelectorAll("tr[data-id] .u-clave").forEach((b) => b.addEventListener("click", async () => {
      const tr = b.closest("tr"), p = perfil(tr.dataset.id);
      if (!confirm(`¿Generar una contraseña nueva para ${p.full_name}? La actual deja de funcionar.`)) return;
      b.disabled = true;
      const { data, error } = await sb.functions.invoke("admin-reset-password", { body: { user_id: p.id } });
      b.disabled = false;
      if (error || !data?.password) {
        let det = data?.error;
        try { det = det || (await error.context.json()).error; } catch { /* sin detalle */ }
        toast(det || errorMsg(error), true); return;
      }
      const m = $("#modal"); S.tareaAbierta = null;
      m.innerHTML = `
        <div class="modal-head"><strong>Contraseña temporal</strong><button class="icon-btn" id="m-cerrar" aria-label="Cerrar">✕</button></div>
        <div class="modal-body" style="max-width:460px">
          <p>Nueva contraseña para <strong>${esc(p.full_name)}</strong> (${esc(p.email)}):</p>
          <div class="clave-temporal" id="clave-temp">${esc(data.password)}</div>
          <div class="acciones" style="justify-content:flex-start"><button class="btn primary sm" id="copiar-clave">Copiar</button></div>
          <p class="meta">Pasásela por un medio privado. Al entrar, conviene que la cambie con el ícono 🔑. Esta contraseña no se vuelve a mostrar.</p>
        </div>`;
      m.showModal();
      $("#m-cerrar").onclick = () => m.close();
      $("#copiar-clave").onclick = async () => {
        try { await navigator.clipboard.writeText(data.password); toast("Copiada"); } catch { toast("Seleccioná y copiá a mano", true); }
      };
    }));
    document.querySelectorAll("tr[data-id]").forEach((tr) => {
      tr.querySelector(".u-guardar").addEventListener("click", async () => {
        const id = tr.dataset.id;
        const cambios = { full_name: tr.querySelector(".u-nombre").value.trim() };
        if (id !== S.yo.id) { cambios.role = tr.querySelector(".u-rol").value; cambios.active = tr.querySelector(".u-activo").checked; }
        const { error } = await sb.from("profiles").update(cambios).eq("id", id);
        if (error) { toast(errorMsg(error), true); return; }
        toast("Usuario actualizado"); await cargarTodo(); vistaUsuarios();
      });
    });
  }

  // ---------- Admin: categorías ----------
  function vistaCategorias() {
    if (S.yo.role !== "admin") { location.hash = "#/mi-dia"; return; }
    const uso = (id) => S.tareas.filter((t) => t.category_id === id).length;
    $("#contenido").innerHTML = `
      <h1>Categorías</h1>
      <div class="tabla-scroll"><table>
        <thead><tr><th>Color</th><th>Nombre</th><th>Orden</th><th>Visible</th><th>Tareas</th><th></th></tr></thead>
        <tbody>
          ${S.categorias.map((c) => `
            <tr data-id="${c.id}">
              <td><input type="color" class="c-color" value="${esc(c.color)}"></td>
              <td><input class="c-nombre" value="${esc(c.name)}"></td>
              <td><input type="number" class="c-orden" value="${c.sort_order}" style="width:70px"></td>
              <td><input type="checkbox" class="c-activa" style="width:auto" ${c.active ? "checked" : ""}></td>
              <td>${uso(c.id)}</td>
              <td><button class="btn sm c-guardar">Guardar</button></td>
            </tr>`).join("")}
          <tr id="c-nueva">
            <td><input type="color" class="c-color" value="#64748b"></td>
            <td><input class="c-nombre" placeholder="Nueva categoría"></td>
            <td><input type="number" class="c-orden" value="${S.categorias.length + 1}" style="width:70px"></td>
            <td></td><td></td>
            <td><button class="btn sm primary c-crear">Agregar</button></td>
          </tr>
        </tbody>
      </table></div>
      <p class="meta" style="margin-top:10px">Destildar "Visible" oculta la categoría al crear tareas nuevas, sin afectar las tareas que ya la usan.</p>`;
    const leer = (tr) => ({ name: tr.querySelector(".c-nombre").value.trim(), color: tr.querySelector(".c-color").value, sort_order: Number(tr.querySelector(".c-orden").value) || 0 });
    document.querySelectorAll("tr[data-id]").forEach((tr) => {
      tr.querySelector(".c-guardar").addEventListener("click", async () => {
        const d = { ...leer(tr), active: tr.querySelector(".c-activa").checked };
        if (!d.name) { toast("El nombre no puede quedar vacío", true); return; }
        const { error } = await sb.from("categories").update(d).eq("id", Number(tr.dataset.id));
        if (error) { toast(/duplicate/i.test(error.message) ? "Ya existe una categoría con ese nombre" : errorMsg(error), true); return; }
        toast("Categoría guardada"); await cargarTodo(); vistaCategorias();
      });
    });
    $(".c-crear").addEventListener("click", async () => {
      const d = leer($("#c-nueva"));
      if (!d.name) { toast("Escribí un nombre", true); return; }
      const { error } = await sb.from("categories").insert(d);
      if (error) { toast(/duplicate/i.test(error.message) ? "Ya existe una categoría con ese nombre" : errorMsg(error), true); return; }
      toast("Categoría agregada"); await cargarTodo(); vistaCategorias();
    });
  }
})();
