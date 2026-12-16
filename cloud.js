(() => {
  const online = document.documentElement.dataset.mode === "online";
  const dialog = document.createElement("dialog");
  dialog.className = "cloud-dialog";
  document.body.append(dialog);
  let session;
  let opened;
  let projects = [];
  const table = "/rest/v1/sistemas_projects";
  const copy = value => value === undefined ? undefined : structuredClone(value);
  const empty = value => value == null || value === "";
  const object = value => value && typeof value === "object" && !Array.isArray(value);
  function equal(a, b) {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, index) => equal(value, b[index]));
    return !!(object(a) && object(b) && Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every(key => Object.hasOwn(b, key) && equal(a[key], b[key])));
  }
  const recordId = value => String(value.id);

  async function request(path, method = "GET", data, preferences) {
    const response = await fetch(onlineConfig.url.replace(/\/$/, "") + path, {
      method,
      headers: {
        apikey: onlineConfig.publishableKey,
        ...(session ? { Authorization: "Bearer " + session.access_token } : {}),
        "Content-Type": "application/json",
        ...(preferences ? { Prefer: preferences } : {})
      },
      body: data === undefined ? undefined : JSON.stringify(data)
    });
    const body = await response.text();
    const result = body ? JSON.parse(body) : null;
    if (!response.ok) throw new Error(result?.message || result?.msg || "Error de conexión con Supabase.");
    return result;
  }

  function button(label, action) {
    const node = document.createElement("button");
    node.className = "btn blue";
    node.textContent = label;
    node.type = "button";
    node.onclick = async () => {
      node.disabled = true;
      try { await action(); }
      catch (error) {
        if (dialog.open) dialog.querySelector("[role=status]").textContent = error.message;
        else alert(error.message);
      } finally { node.disabled = false; }
    };
    return node;
  }

  function panel(title) {
    dialog.replaceChildren();
    const heading = document.createElement("h2");
    heading.textContent = title;
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    dialog.append(heading, status);
    if (!dialog.open) dialog.showModal();
    return status;
  }

  function select(label, choices) {
    const wrapper = document.createElement("label");
    wrapper.textContent = label;
    const field = document.createElement("select");
    for (const [value, name] of choices) field.add(new Option(name, value));
    wrapper.append(field);
    dialog.append(wrapper);
    return field;
  }

  async function show(mode) {
    if (!session) {
      panel("Iniciar sesión en Sistemas Online");
      const email = document.createElement("input");
      email.type = "email";
      email.placeholder = "Correo";
      email.setAttribute("aria-label", "Correo");
      const password = document.createElement("input");
      password.type = "password";
      password.placeholder = "Contraseña";
      password.setAttribute("aria-label", "Contraseña");
      dialog.append(email, password, button("Entrar", async () => {
        session = await request("/auth/v1/token?grant_type=password", "POST", { email: email.value.trim(), password: password.value });
        await show(mode);
      }), button("Cerrar", () => dialog.close()));
      return;
    }

    const status = panel(mode === "send" ? "Enviar a Sistemas Online" : mode === "pull" ? "Traer de Sistemas Online" : "Proyectos online");
    dialog.append(button("Cerrar", () => dialog.close()), button("Cerrar sesión", () => {
      session = null;
      opened = null;
      dialog.close();
    }));
    projects = await request(table + "?select=id,name,revision&order=name.asc");
    const remote = select("Proyecto online", [["", mode === "pull" ? "Elige un proyecto" : "Proyecto nuevo"], ...projects.map(project => [project.id, project.name])]);
    const local = online ? null : select("Proyecto móvil", [["", mode === "pull" ? "Crear copia móvil" : "Elige un proyecto"], ...appState.savedReports.map(report => [report.id, report.header || "Informe " + report.number])]);
    if (mode === "send") local.onchange = () => {
      const linked = getReport(local.value)?.cloudId;
      remote.value = projects.some(project => project.id === linked) ? linked : "";
    };
    const mergeMode = mode === "pull" ? select("Correcciones", [["fill", "Rellenar campos vacíos"], ["apply", "Aplicar correcciones"]]) : null;

    if (mode === "manage") {
      dialog.append(button("Crear proyecto", async () => {
        const name = prompt("Nombre del proyecto")?.trim();
        if (!name) return;
        const project = await create(name, { header: name, format: "new", sourceEntries: [] });
        openOnline(project);
      }), button("Abrir proyecto", async () => openOnline(await load(remote.value))), button("Renombrar", async () => {
        const project = await load(remote.value);
        const name = prompt("Nombre del proyecto", project.name)?.trim();
        if (!name) return;
        const updated = await update(project, { ...project.data, header: name }, name);
        if (opened?.id === updated.id) {
          openOnline(updated);
        } else await show(mode);
      }), button("Eliminar proyecto", async () => {
        const project = await load(remote.value);
        if (!await ask("Eliminar proyecto", project.name)) return;
        await request(table + "?id=eq." + project.id, "DELETE");
        if (opened?.id === project.id) {
          opened = null;
          appState.savedReports = [];
          appState.current = defaultState().current;
          saveState();
          renderHome();
          showScreen("homeScreen");
        }
        await show(mode);
      }));
      return;
    }

    dialog.append(button(mode === "send" ? "Enviar" : "Traer", async () => {
      if (mode === "send" && !local.value) throw new Error("Elige el proyecto del móvil.");
      const cloud = remote.value ? await load(remote.value) : null;
      if (mode === "pull" && !cloud) throw new Error("Elige el proyecto online.");
      const report = getReport(local.value) || (cloud && appState.savedReports.find(item => item.cloudId === cloud.id));
      const name = cloud?.name || prompt("Nombre del proyecto", report.header)?.trim();
      if (!name) return;
      if (!await ask(mode === "send" ? "Confirmar envío" : "Confirmar importación", name)) return;
      if (report && !report.sourceEntries) report.sourceEntries = entriesFromSavedReport(report);
      const mobile = report ? clean(report) : {};
      const base = report?.cloudSync?.id === cloud?.id ? report?.cloudSync : undefined;
      const result = mode === "send"
        ? await merge(cloud?.data || {}, mobile, base?.remote, base?.local, false, "Online", "Móvil")
        : await merge(mobile, cloud.data, base?.local, base?.remote, mergeMode.value === "fill", "Móvil", "Online", base?.fromSend);
      if (mode === "send") {
        const saved = cloud ? await update(cloud, result.data) : await create(name, result.data);
        report.cloudId = saved.id;
        report.cloudSync = { id: saved.id, local: baseline(mobile), remote: baseline(saved.data), fromSend: true };
      } else {
        const next = {
          ...result.data, id: report?.id || makeId(), number: report?.number || getNextReportNumber(),
          header: result.data.header || name, cloudId: cloud.id,
          cloudSync: mergeMode.value === "fill" ? base : { id: cloud.id, local: baseline(result.data), remote: baseline(cloud.data) }, systems: []
        };
        appState.savedReports = appState.savedReports.filter(item => item.id !== next.id);
        appState.savedReports.push(next);
        if (appState.current.editingId === next.id) appState.current = defaultState().current;
      }
      const localOk = saveStateToLocalStorage();
      const dbOk = await saveStateToDb(appState);
      const hasPhotos = result.data.sourceEntries.some(entry => entry.photos?.some(Boolean));
      if (!dbOk && (hasPhotos || !localOk)) throw new Error("No se pudo guardar en el móvil.");
      renderHome();
      panel(name).textContent = summary(result);
      dialog.append(button("Cerrar", () => dialog.close()));
    }));
    status.textContent = "";
  }

  function ask(title, name) {
    return choice(title, name, ["Continuar", "Cancelar"]).then(value => value === 0);
  }

  async function choice(title, message, labels) {
    const prompt = document.createElement("dialog");
    prompt.className = "cloud-dialog";
    const form = document.createElement("form");
    form.method = "dialog";
    const heading = document.createElement("h2");
    heading.textContent = title;
    const details = document.createElement("pre");
    details.textContent = message;
    form.append(heading, details);
    labels.forEach((label, index) => {
      const action = document.createElement("button");
      action.className = "btn";
      action.value = index;
      action.textContent = label;
      form.append(action);
    });
    prompt.append(form);
    document.body.append(prompt);
    return new Promise(resolve => {
      prompt.addEventListener("close", () => {
        resolve(prompt.returnValue === "" ? -1 : Number(prompt.returnValue));
        prompt.remove();
      }, { once: true });
      prompt.showModal();
    });
  }

  function clean(report) {
    const data = {};
    for (const key of ["header", "format", "revisionNumber", "revisionText", "notes", "systemList"]) {
      if (report[key] !== undefined) data[key] = copy(report[key]);
    }
    data.sourceEntries = (report.sourceEntries || []).map(({ mountedHtml, mountedText, ...entry }) => copy(entry));
    return data;
  }

  function baseline(report) {
    const data = clean(report);
    for (const entry of data.sourceEntries) delete entry.photos;
    for (const sheet of data.systemList?.sheets || []) {
      for (const row of sheet.rows) delete row.photos;
    }
    return data;
  }

  async function merge(destination, incoming, leftBase, rightBase, fillOnly, leftName, rightName, applySyncedRemote = false) {
    async function field(left, right, previousLeft, previousRight, path) {
      if (equal(left, right) || right === undefined) return copy(left);
      if (path.endsWith(".photos")) return [...new Set([...(left || []).filter(Boolean), ...(right || []).filter(Boolean)])];
      if (Array.isArray(left) && Array.isArray(right) && /\.(sheets|rows|cells)$/.test(path)) {
        const key = (item, index) => path.endsWith(".sheets") ? item.name : path.endsWith(".rows") ? item.id || index : index;
        const map = values => new Map((values || []).map((item, index) => [key(item, index), item]));
        const target = map(left);
        const leftHistory = map(previousLeft);
        const rightHistory = map(previousRight);
        for (const [id, value] of map(right)) {
          target.set(id, await field(target.get(id), value, leftHistory.get(id), rightHistory.get(id), path + "." + id));
        }
        return [...target.values()];
      }
      if (object(left) && object(right)) {
        const entries = [];
        for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
          entries.push([key, await field(left[key], right[key], previousLeft?.[key], previousRight?.[key], path + "." + key)]);
        }
        return Object.fromEntries(entries);
      }
      if (fillOnly) return copy(empty(left) ? right : left);
      if (left === undefined) return copy(right);
      if (applySyncedRemote && equal(left, previousLeft) && equal(right, previousRight)) return copy(right);
      if (previousRight !== undefined && equal(right, previousRight)) return copy(left);
      if (previousLeft !== undefined && equal(left, previousLeft)) return copy(right);
      if (previousLeft === undefined && previousRight === undefined && empty(right)) return copy(left);
      if (previousLeft === undefined && previousRight === undefined && empty(left)) return copy(right);
      const answer = await choice("Conflicto en " + path, leftName + "\n" + JSON.stringify(left, null, 2) + "\n\n" + rightName + "\n" + JSON.stringify(right, null, 2), [leftName, rightName, "Cancelar transferencia"]);
      if (answer < 0 || answer === 2) throw new Error("Transferencia cancelada.");
      return copy(answer === 0 ? left : right);
    }
    const { sourceEntries: local = [], ...left } = destination;
    const { sourceEntries: remote = [], ...right } = incoming;
    const data = await field(left, right, leftBase, rightBase, "Proyecto");
    const records = new Map(local.map(entry => [recordId(entry), entry]));
    const previousLeft = new Map((leftBase?.sourceEntries || []).map(entry => [recordId(entry), entry]));
    const previousRight = new Map((rightBase?.sourceEntries || []).map(entry => [recordId(entry), entry]));
    let added = 0, updated = 0, unchanged = 0;
    for (const entry of remote) {
      const id = recordId(entry);
      if (!records.has(id)) { records.set(id, copy(entry)); added++; continue; }
      const existing = records.get(id);
      const next = await field(existing, entry, previousLeft.get(id), previousRight.get(id), entry.meta?.denomination || entry.type || id);
      if (equal(existing, next)) unchanged++;
      else { records.set(id, next); updated++; }
    }
    data.sourceEntries = [...records.values()];
    return { data, added, updated, unchanged };
  }

  function summary({ added, updated, unchanged }) {
    return `Fichas añadidas: ${added}. Actualizadas: ${updated}. Sin cambios: ${unchanged}.`;
  }
  async function load(id) {
    if (!id) throw new Error("Elige un proyecto online.");
    const [project] = await request(table + "?id=eq." + encodeURIComponent(id));
    if (!project) throw new Error("El proyecto ya no está disponible.");
    return project;
  }
  async function create(name, data) {
    const [project] = await request(table, "POST", { owner_id: session.user.id, name, data }, "return=representation");
    return project;
  }
  async function update(project, data, name = project.name) {
    const [saved] = await request(table + "?id=eq." + project.id + "&revision=eq." + project.revision, "PATCH",
      { name, data, revision: project.revision + 1 }, "return=representation");
    if (!saved) throw new Error("El proyecto cambió durante esta operación. Vuelve a intentarlo.");
    return saved;
  }
  function openOnline(project) {
    opened = project;
    const report = { ...copy(project.data), id: project.id, number: 1, header: project.data.header || project.name, systems: [] };
    appState.savedReports = [report];
    if (dialog.open) dialog.close();
    openSavedReport(report);
  }

  const actions = document.getElementById("systemsCloudActions");
  if (online) {
    actions.append(button("Proyectos online", () => show("manage")));
    document.getElementById("newSystemBtn").hidden = true;
    const tools = document.getElementById("systemsCloudReportActions");
    const saveOnline = button("Guardar cambios online", async () => {
      if (!session || !opened || appState.current.editingId !== opened.id) throw new Error("Abre el proyecto desde Proyectos online.");
      syncReportDetailFields();
      const draft = clean({ ...appState.current, sourceEntries: appState.current.entries });
      const current = await load(opened.id);
      const result = await merge(current.data, draft, opened.data, opened.data, false, "Online", "Esta edición");
      opened = await update(current, result.data);
      openOnline(opened);
      setStatus(els.reportStatus, "Cambios guardados online. " + summary(result));
    });
    document.getElementById("saveReportDetailBtn").hidden = true;
    document.getElementById("deleteReportDetailBtn").hidden = true;
    tools.append(saveOnline, button("Descargar fichas en Excel", async () => {
      const entries = appState.current.entries;
      const book = new ExcelJS.Workbook();
      const sheet = book.addWorksheet("Sistemas");
      const photoCount = Math.max(0, ...entries.map(entry => entry.photos?.length || 0));
      sheet.addRow(["ID", "Tipo", "SYCo", "Cliente", "Edificio", "Sistema", "Denominación", "Estados", "Textos", "Secciones",
        ...Array.from({ length: photoCount }, (_, index) => "Foto " + (index + 1))]);
      for (const entry of entries) {
        const meta = entry.meta || {};
        const row = sheet.addRow([entry.id, entry.type, meta.syco, meta.client, meta.building, meta.system, meta.denomination,
          JSON.stringify(entry.checks || {}), JSON.stringify(entry.checkNotes || {}), JSON.stringify(entry.sections || {})]);
        if (entry.photos?.some(Boolean)) row.height = 88;
        entry.photos?.forEach((photo, index) => { if (photo) addPhotoToExcelCell(book, sheet, row, 10 + index, photo); });
      }
      sheet.columns.forEach(column => { column.width = 23; });
      downloadBlob(await book.xlsx.writeBuffer(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "sistemas-online.xlsx");
    }));
  } else {
    actions.append(button("Enviar a Sistemas Online", () => show("send")), button("Traer de Sistemas Online", () => show("pull")));
  }
})();
