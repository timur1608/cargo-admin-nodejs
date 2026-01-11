const API = {
  destinations: "/api/destinations",
  vehicles: "/api/vehicles",
  trips: "/api/trips",
  tripCargos: (tripId) => `/api/trips/${encodeURIComponent(tripId)}/cargos`,
  cargos: "/api/cargos",
  cargo: (id) => `/api/cargos/${encodeURIComponent(id)}`,
  moveCargo: (id) => `/api/cargos/${encodeURIComponent(id)}/move`,
};

const el = (id) => document.getElementById(id);

const state = {
  destinations: [],
  vehicles: [],
  trips: [],
  selectedTripId: null,
  cargos: [],
  usedCells: 0,
  capacity: 0,
  dirtyTripForm: false,
  editingCargoId: null,
};

function toast(title, message, kind = "info") {
  const box = el("toast");
  box.innerHTML = `<div class="t">${escapeHtml(title)}</div><div class="m">${escapeHtml(message)}</div>`;
  box.hidden = false;

  box.style.borderColor =
    kind === "danger" ? "rgba(255,77,77,0.65)" :
    kind === "warn" ? "rgba(255,204,102,0.65)" :
    kind === "ok" ? "rgba(43,214,123,0.65)" :
    "rgba(42,55,102,1)";

  setTimeout(() => { box.hidden = true; }, 3200);
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

async function apiFetch(url, options) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.message || data?.error || `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data;
}

function setStatus(text) {
  el("status").textContent = text || "";
}

function vehicleTypeRu(type) {
  if (type === "van") return "фургон";
  if (type === "truck") return "грузовик";
  if (type === "semi") return "фура";
  return type;
}

function fillSelect(selectEl, items, getValue, getLabel) {
  selectEl.innerHTML = "";
  for (const it of items) {
    const opt = document.createElement("option");
    opt.value = getValue(it);
    opt.textContent = getLabel(it);
    selectEl.appendChild(opt);
  }
}

function getTripById(id) {
  return state.trips.find(t => t.id === id) || null;
}

function renderTrips() {
  const wrap = el("tripsList");
  wrap.innerHTML = "";

  if (state.trips.length === 0) {
    wrap.innerHTML = `<div class="empty">Пока нет рейсов. Нажмите «Добавить рейс».</div>`;
    return;
  }

  for (const t of state.trips) {
    const div = document.createElement("div");
    div.className = "trip" + (t.id === state.selectedTripId ? " active" : "");
    const load = `${t.usedCells}/${t.capacity}`;

    div.innerHTML = `
      <div class="row">
        <div class="title">${escapeHtml(t.destinationName)}</div>
        <div class="badge">${escapeHtml(load)}</div>
      </div>
      <div class="sub">${escapeHtml(t.vehicleName)} · ${vehicleTypeRu(t.vehicleType)}</div>
      <div class="id">${escapeHtml(t.id)}</div>
    `;

    div.onclick = () => selectTrip(t.id);
    wrap.appendChild(div);
  }
}

function setTripFormEnabled(enabled) {
  el("btnDeleteTrip").disabled = !enabled;
  el("btnNewCargo").disabled = !enabled;
  el("tripDestination").disabled = !enabled;
  el("tripVehicle").disabled = !enabled;

  el("btnSaveTrip").disabled = !enabled || !state.dirtyTripForm;
  el("btnCancelTrip").disabled = !enabled || !state.dirtyTripForm;
}

function markTripDirty(isDirty) {
  state.dirtyTripForm = isDirty;
  setTripFormEnabled(!!state.selectedTripId);
}

function renderTripDetails() {
  const t = state.selectedTripId ? getTripById(state.selectedTripId) : null;

  if (!t) {
    el("tripId").value = "";
    el("tripDestination").value = "";
    el("tripVehicle").value = "";
    el("tripCapacityHint").textContent = "";
    el("loadPill").textContent = "—";
    setTripFormEnabled(false);

    el("cargosTable").hidden = true;
    el("cargosEmpty").hidden = false;
    el("cargosEmpty").textContent = "Выберите рейс слева";
    return;
  }

  el("tripId").value = t.id;
  el("tripDestination").value = t.destinationId;
  el("tripVehicle").value = t.vehicleId;

  const veh = state.vehicles.find(v => v.id === t.vehicleId);
  el("tripCapacityHint").textContent = veh
    ? `Тип: ${vehicleTypeRu(veh.type)} · Вместимость: ${veh.capacity} ячеек`
    : "";

  el("loadPill").textContent = `${state.usedCells}/${state.capacity} ячеек`;
  setTripFormEnabled(true);
}

function renderCargos() {
  const tbody = el("cargosBody");
  tbody.innerHTML = "";

  if (!state.selectedTripId) return;

  el("cargosEmpty").hidden = state.cargos.length !== 0;
  el("cargosTable").hidden = state.cargos.length === 0;

  if (state.cargos.length === 0) {
    el("cargosEmpty").textContent = "В этом рейсе пока нет грузов";
    return;
  }

  const trip = getTripById(state.selectedTripId);
  const sameDestTrips = state.trips.filter(x => x.destinationId === trip.destinationId);

  for (const c of state.cargos) {
    const tr = document.createElement("tr");

    const moveSelect = document.createElement("select");
    fillSelect(
      moveSelect,
      sameDestTrips,
      (x) => x.id,
      (x) => `${x.destinationName} · ${x.vehicleName} (${x.usedCells}/${x.capacity})`
    );
    moveSelect.value = c.tripId;
    moveSelect.onchange = async () => {
      const toTripId = moveSelect.value;
      if (toTripId === c.tripId) return;
      await moveCargo(c.id, toTripId);
    };

    tr.innerHTML = `
      <td class="mono">${escapeHtml(c.id)}</td>
      <td>${escapeHtml(c.name)}</td>
      <td>${escapeHtml(c.size)}</td>
      <td></td>
      <td style="text-align:right;"></td>
    `;

    tr.children[3].appendChild(moveSelect);

    const actions = document.createElement("div");
    actions.style.display = "flex";
    actions.style.gap = "8px";
    actions.style.justifyContent = "flex-end";

    const btnEdit = document.createElement("button");
    btnEdit.className = "btn";
    btnEdit.textContent = "Редакт.";
    btnEdit.onclick = () => openCargoDialog("edit", c);

    const btnDel = document.createElement("button");
    btnDel.className = "btn danger";
    btnDel.textContent = "Удалить";
    btnDel.onclick = () => deleteCargo(c.id);

    actions.appendChild(btnEdit);
    actions.appendChild(btnDel);
    tr.children[4].appendChild(actions);

    tbody.appendChild(tr);
  }
}

async function loadInitial() {
  setStatus("Загрузка справочников…");
  state.destinations = await apiFetch(API.destinations);
  state.vehicles = await apiFetch(API.vehicles);

  fillSelect(el("tripDestination"), state.destinations, d => d.id, d => d.name);
  fillSelect(el("tripVehicle"), state.vehicles, v => v.id, v => `${v.name} · ${vehicleTypeRu(v.type)} · ${v.capacity} ячеек`);

  fillSelect(el("dlgTripDestination"), state.destinations, d => d.id, d => d.name);
  fillSelect(el("dlgTripVehicle"), state.vehicles, v => v.id, v => `${v.name} · ${vehicleTypeRu(v.type)} · ${v.capacity} ячеек`);

  setStatus("Загрузка рейсов…");
  await refreshTrips();
  setStatus("");
}

async function refreshTrips() {
  state.trips = await apiFetch(API.trips);
  renderTrips();

  if (state.selectedTripId && !getTripById(state.selectedTripId)) {
    state.selectedTripId = null;
  }

  renderTripDetails();
  if (state.selectedTripId) {
    await refreshCargos(state.selectedTripId);
  }
}

async function refreshCargos(tripId) {
  const data = await apiFetch(API.tripCargos(tripId));
  state.cargos = data.cargos;
  state.usedCells = data.usedCells;
  state.capacity = data.capacity;

  renderTripDetails();
  renderCargos();
}

async function selectTrip(tripId) {
  state.selectedTripId = tripId;
  state.dirtyTripForm = false;
  renderTrips();
  await refreshCargos(tripId);
}

async function createTrip(destinationId, vehicleId) {
  try {
    const data = await apiFetch(API.trips, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ destinationId, vehicleId })
    });
    toast("Рейс создан", `ID: ${data.id}`, "ok");
    await refreshTrips();
    await selectTrip(data.id);
  } catch (e) {
    toast("Не удалось создать рейс", e.message, e.status === 409 ? "warn" : "danger");
  }
}

async function saveTrip() {
  const tripId = state.selectedTripId;
  if (!tripId) return;

  const destinationId = el("tripDestination").value;
  const vehicleId = el("tripVehicle").value;

  try {
    await apiFetch(`${API.trips}/${encodeURIComponent(tripId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ destinationId, vehicleId })
    });
    toast("Сохранено", "Рейс обновлён", "ok");
    markTripDirty(false);
    await refreshTrips();
    await refreshCargos(tripId);
  } catch (e) {
    toast("Нельзя сохранить", e.message, e.status === 409 ? "warn" : "danger");
    await refreshTrips();
    if (state.selectedTripId) await refreshCargos(state.selectedTripId);
    markTripDirty(false);
  }
}

async function deleteTrip() {
  const tripId = state.selectedTripId;
  if (!tripId) return;

  if (!confirm("Удалить рейс? Все грузы этого рейса тоже удалятся.")) return;

  try {
    await apiFetch(`${API.trips}/${encodeURIComponent(tripId)}`, { method: "DELETE" });
    toast("Удалено", "Рейс удалён", "ok");
    state.selectedTripId = null;
    state.cargos = [];
    await refreshTrips();
  } catch (e) {
    toast("Не удалось удалить", e.message, "danger");
  }
}

function openTripDialog() {
  const dlg = el("dlgTrip");
  el("dlgTripTitle").textContent = "Новый рейс";
  dlg.showModal();

  dlg.onclose = async () => {
    if (dlg.returnValue !== "ok") return;
    const destinationId = el("dlgTripDestination").value;
    const vehicleId = el("dlgTripVehicle").value;
    await createTrip(destinationId, vehicleId);
  };
}

function openCargoDialog(mode, cargo) {
  const dlg = el("dlgCargo");
  state.editingCargoId = mode === "edit" ? cargo.id : null;

  el("dlgCargoTitle").textContent = mode === "edit" ? "Редактировать груз" : "Новый груз";
  el("dlgCargoName").value = mode === "edit" ? cargo.name : "";
  el("dlgCargoSize").value = mode === "edit" ? cargo.size : 1;

  dlg.showModal();

  dlg.onclose = async () => {
    if (dlg.returnValue !== "ok") return;

    const name = el("dlgCargoName").value.trim();
    const size = Number(el("dlgCargoSize").value);

    if (!name) {
      toast("Проверьте данные", "Наименование не должно быть пустым", "warn");
      return;
    }
    if (!Number.isInteger(size) || size <= 0) {
      toast("Проверьте данные", "Размер должен быть целым числом > 0", "warn");
      return;
    }

    if (mode === "edit") {
      await updateCargo(state.editingCargoId, name, size);
    } else {
      await createCargo(name, size);
    }
  };
}

async function createCargo(name, size) {
  const tripId = state.selectedTripId;
  if (!tripId) return;

  try {
    const data = await apiFetch(API.cargos, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tripId, name, size })
    });
    toast("Груз добавлен", `ID: ${data.id}`, "ok");
    await refreshTrips();
    await refreshCargos(tripId);
  } catch (e) {
    toast("Нельзя добавить груз", e.message, e.status === 409 ? "warn" : "danger");
  }
}

async function updateCargo(cargoId, name, size) {
  const tripId = state.selectedTripId;
  if (!tripId) return;

  try {
    await apiFetch(API.cargo(cargoId), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, size })
    });
    toast("Сохранено", "Груз обновлён", "ok");
    await refreshTrips();
    await refreshCargos(tripId);
  } catch (e) {
    toast("Нельзя изменить груз", e.message, e.status === 409 ? "warn" : "danger");
  }
}

async function deleteCargo(cargoId) {
  const tripId = state.selectedTripId;
  if (!tripId) return;

  if (!confirm("Удалить груз?")) return;

  try {
    await apiFetch(API.cargo(cargoId), { method: "DELETE" });
    toast("Удалено", "Груз удалён", "ok");
    await refreshTrips();
    await refreshCargos(tripId);
  } catch (e) {
    toast("Не удалось удалить", e.message, "danger");
  }
}

async function moveCargo(cargoId, toTripId) {
  const fromTripId = state.selectedTripId;

  try {
    await apiFetch(API.moveCargo(cargoId), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ toTripId })
    });
    toast("Перенос выполнен", "Груз перемещён", "ok");
    await refreshTrips();
    if (fromTripId) await refreshCargos(fromTripId);
  } catch (e) {
    toast("Нельзя перенести груз", e.message, e.status === 409 ? "warn" : "danger");
    if (fromTripId) await refreshCargos(fromTripId);
  }
}

// handlers
el("btnNewTrip").onclick = openTripDialog;
el("btnDeleteTrip").onclick = deleteTrip;
el("btnSaveTrip").onclick = saveTrip;

el("btnCancelTrip").onclick = async () => {
  markTripDirty(false);
  await refreshTrips();
  if (state.selectedTripId) await refreshCargos(state.selectedTripId);
};

el("btnNewCargo").onclick = () => openCargoDialog("new", null);

el("tripDestination").onchange = () => markTripDirty(true);
el("tripVehicle").onchange = () => markTripDirty(true);

loadInitial().catch((e) => {
  console.error(e);
  toast("Ошибка запуска", String(e.message || e), "danger");
  setStatus("Ошибка. Проверьте, что сервер запущен и БД доступна.");
});
