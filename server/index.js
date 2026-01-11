require("dotenv").config();

const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const express = require("express");
const morgan = require("morgan");
const { z } = require("zod");

const { query, withTx } = require("./db");
const { PORT, CAPACITY } = require("./config");

const app = express();
app.use(morgan("dev"));
app.use(express.json());

// раздача клиента
app.use("/", express.static(path.join(__dirname, "..", "public")));

function uuid() {
  return crypto.randomUUID();
}

function businessConflict(res, message) {
  return res.status(409).json({ error: "BUSINESS_CONFLICT", message });
}

async function initDb() {
  const initSql = fs.readFileSync(path.join(__dirname, "init.sql"), "utf8");
  await query(initSql);

  // seed destinations
  const destCount = await query("SELECT COUNT(*)::int AS c FROM destinations");
  if (destCount.rows[0].c === 0) {
    await query(`
      INSERT INTO destinations (id, name) VALUES
      ('paris','Париж'),
      ('lyon','Лион'),
      ('marseille','Марсель'),
      ('lille','Лилль')
    `);
  }

  // seed vehicles
  const vehCount = await query("SELECT COUNT(*)::int AS c FROM vehicles");
  if (vehCount.rows[0].c === 0) {
    await query(`
      INSERT INTO vehicles (id, name, type) VALUES
      ('veh-001','Renault Kangoo','van'),
      ('veh-002','GAZon Next','truck'),
      ('veh-003','Volvo FH + полуприцеп','semi')
    `);
  }
}

async function getTrip(tripId) {
  const r = await query("SELECT * FROM trips WHERE id=$1", [tripId]);
  return r.rows[0] || null;
}

async function getVehicle(vehicleId) {
  const r = await query("SELECT * FROM vehicles WHERE id=$1", [vehicleId]);
  return r.rows[0] || null;
}

async function getTripUsedCells(tripId) {
  const r = await query("SELECT COALESCE(SUM(size),0)::int AS used FROM cargos WHERE trip_id=$1", [tripId]);
  return r.rows[0].used;
}

async function getTripCapacity(tripId) {
  const r = await query(`
    SELECT v.type
    FROM trips t
    JOIN vehicles v ON v.id=t.vehicle_id
    WHERE t.id=$1
  `, [tripId]);
  if (r.rowCount === 0) return null;
  return CAPACITY[r.rows[0].type];
}

// --- API ---
app.get("/api/health", (req, res) => res.json({ ok: true }));

app.get("/api/destinations", async (req, res) => {
  const r = await query("SELECT id, name FROM destinations ORDER BY name");
  res.json(r.rows);
});

app.get("/api/vehicles", async (req, res) => {
  const r = await query("SELECT id, name, type FROM vehicles ORDER BY name");
  res.json(r.rows.map(v => ({ ...v, capacity: CAPACITY[v.type] })));
});

// список рейсов (+ usedCells)
app.get("/api/trips", async (req, res) => {
  const r = await query(`
    SELECT
      t.id,
      t.destination_id AS "destinationId",
      d.name AS "destinationName",
      t.vehicle_id AS "vehicleId",
      v.name AS "vehicleName",
      v.type AS "vehicleType",
      t.created_at AS "createdAt",
      COALESCE((SELECT SUM(c.size) FROM cargos c WHERE c.trip_id = t.id), 0)::int AS "usedCells"
    FROM trips t
    JOIN destinations d ON d.id = t.destination_id
    JOIN vehicles v ON v.id = t.vehicle_id
    ORDER BY t.created_at DESC
  `);

  res.json(r.rows.map(row => ({
    ...row,
    capacity: CAPACITY[row.vehicleType]
  })));
});

// создать рейс
app.post("/api/trips", async (req, res) => {
  const schema = z.object({
    destinationId: z.string().min(1),
    vehicleId: z.string().min(1)
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "VALIDATION", details: parsed.error.flatten() });

  const { destinationId, vehicleId } = parsed.data;

  const dest = await query("SELECT id FROM destinations WHERE id=$1", [destinationId]);
  if (dest.rowCount === 0) return res.status(400).json({ error: "VALIDATION", message: "Неизвестный пункт назначения" });

  const veh = await getVehicle(vehicleId);
  if (!veh) return res.status(400).json({ error: "VALIDATION", message: "Неизвестный автомобиль" });

  const id = uuid();
  await query("INSERT INTO trips (id, destination_id, vehicle_id) VALUES ($1,$2,$3)", [id, destinationId, vehicleId]);

  res.status(201).json({ id });
});

// изменить рейс (destination/vehicle), проверка вместимости при смене авто
app.put("/api/trips/:id", async (req, res) => {
  const tripId = req.params.id;

  const schema = z.object({
    destinationId: z.string().min(1),
    vehicleId: z.string().min(1)
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "VALIDATION", details: parsed.error.flatten() });

  const trip = await getTrip(tripId);
  if (!trip) return res.status(404).json({ error: "NOT_FOUND", message: "Рейс не найден" });

  const { destinationId, vehicleId } = parsed.data;

  const dest = await query("SELECT id FROM destinations WHERE id=$1", [destinationId]);
  if (dest.rowCount === 0) return res.status(400).json({ error: "VALIDATION", message: "Неизвестный пункт назначения" });

  const veh = await getVehicle(vehicleId);
  if (!veh) return res.status(400).json({ error: "VALIDATION", message: "Неизвестный автомобиль" });

  const used = await getTripUsedCells(tripId);
  const cap = CAPACITY[veh.type];
  if (used > cap) {
    return businessConflict(res, `Нельзя выбрать этот автомобиль: грузов уже на ${used} ячеек, а вместимость ${cap}.`);
  }

  await query("UPDATE trips SET destination_id=$1, vehicle_id=$2 WHERE id=$3", [destinationId, vehicleId, tripId]);
  res.json({ ok: true });
});

// удалить рейс (CASCADE удалит грузы)
app.delete("/api/trips/:id", async (req, res) => {
  const tripId = req.params.id;

  const trip = await getTrip(tripId);
  if (!trip) return res.status(404).json({ error: "NOT_FOUND", message: "Рейс не найден" });

  await query("DELETE FROM trips WHERE id=$1", [tripId]);
  res.json({ ok: true });
});

// грузы рейса (+ used/capacity)
app.get("/api/trips/:id/cargos", async (req, res) => {
  const tripId = req.params.id;

  const trip = await getTrip(tripId);
  if (!trip) return res.status(404).json({ error: "NOT_FOUND", message: "Рейс не найден" });

  const cargos = await query(`
    SELECT
      id,
      name,
      size,
      trip_id AS "tripId",
      created_at AS "createdAt"
    FROM cargos
    WHERE trip_id=$1
    ORDER BY created_at DESC
  `, [tripId]);

  const used = await getTripUsedCells(tripId);
  const cap = await getTripCapacity(tripId);

  res.json({ cargos: cargos.rows, usedCells: used, capacity: cap });
});

// создать груз (проверка вместимости)
app.post("/api/cargos", async (req, res) => {
  const schema = z.object({
    tripId: z.string().min(1),
    name: z.string().min(1),
    size: z.number().int().positive()
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "VALIDATION", details: parsed.error.flatten() });

  const { tripId, name, size } = parsed.data;

  const trip = await getTrip(tripId);
  if (!trip) return res.status(404).json({ error: "NOT_FOUND", message: "Рейс не найден" });

  const used = await getTripUsedCells(tripId);
  const cap = await getTripCapacity(tripId);

  if (used + size > cap) {
    return businessConflict(res, `Нельзя добавить груз: будет ${used + size}/${cap} ячеек (переполнение).`);
  }

  const id = uuid();
  await query("INSERT INTO cargos (id, trip_id, name, size) VALUES ($1,$2,$3,$4)", [id, tripId, name, size]);

  res.status(201).json({ id });
});

// изменить груз (проверка вместимости)
app.put("/api/cargos/:id", async (req, res) => {
  const cargoId = req.params.id;

  const schema = z.object({
    name: z.string().min(1),
    size: z.number().int().positive()
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "VALIDATION", details: parsed.error.flatten() });

  const cargoR = await query("SELECT * FROM cargos WHERE id=$1", [cargoId]);
  if (cargoR.rowCount === 0) return res.status(404).json({ error: "NOT_FOUND", message: "Груз не найден" });

  const cargo = cargoR.rows[0];
  const { name, size } = parsed.data;

  const used = await getTripUsedCells(cargo.trip_id);
  const cap = await getTripCapacity(cargo.trip_id);

  const usedWithoutThis = used - cargo.size;
  if (usedWithoutThis + size > cap) {
    return businessConflict(res, `Нельзя изменить груз: будет ${usedWithoutThis + size}/${cap} ячеек (переполнение).`);
  }

  await query("UPDATE cargos SET name=$1, size=$2 WHERE id=$3", [name, size, cargoId]);
  res.json({ ok: true });
});

// удалить груз
app.delete("/api/cargos/:id", async (req, res) => {
  const cargoId = req.params.id;

  const cargoR = await query("SELECT * FROM cargos WHERE id=$1", [cargoId]);
  if (cargoR.rowCount === 0) return res.status(404).json({ error: "NOT_FOUND", message: "Груз не найден" });

  await query("DELETE FROM cargos WHERE id=$1", [cargoId]);
  res.json({ ok: true });
});

// перенос груза (destination совпадает) + проверка вместимости (транзакционно)
app.put("/api/cargos/:id/move", async (req, res) => {
  const cargoId = req.params.id;

  const schema = z.object({ toTripId: z.string().min(1) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "VALIDATION", details: parsed.error.flatten() });

  const { toTripId } = parsed.data;

  try {
    const result = await withTx(async (client) => {
      const cargoR = await client.query("SELECT * FROM cargos WHERE id=$1 FOR UPDATE", [cargoId]);
      if (cargoR.rowCount === 0) return { status: 404, body: { error: "NOT_FOUND", message: "Груз не найден" } };
      const cargo = cargoR.rows[0];

      const fromTripR = await client.query("SELECT * FROM trips WHERE id=$1 FOR UPDATE", [cargo.trip_id]);
      if (fromTripR.rowCount === 0) return { status: 404, body: { error: "NOT_FOUND", message: "Исходный рейс не найден" } };
      const fromTrip = fromTripR.rows[0];

      const toTripR = await client.query("SELECT * FROM trips WHERE id=$1 FOR UPDATE", [toTripId]);
      if (toTripR.rowCount === 0) return { status: 404, body: { error: "NOT_FOUND", message: "Целевой рейс не найден" } };
      const toTrip = toTripR.rows[0];

      if (fromTrip.destination_id !== toTrip.destination_id) {
        return { status: 409, body: { error: "BUSINESS_CONFLICT", message: "Нельзя перенести груз: пункт назначения целевого рейса не совпадает." } };
      }

      const vehR = await client.query("SELECT type FROM vehicles WHERE id=$1", [toTrip.vehicle_id]);
      if (vehR.rowCount === 0) return { status: 400, body: { error: "VALIDATION", message: "Неизвестный автомобиль целевого рейса" } };

      const toCap = CAPACITY[vehR.rows[0].type];
      const usedR = await client.query("SELECT COALESCE(SUM(size),0)::int AS used FROM cargos WHERE trip_id=$1", [toTrip.id]);
      const toUsed = usedR.rows[0].used;

      if (toUsed + cargo.size > toCap) {
        return { status: 409, body: { error: "BUSINESS_CONFLICT", message: `Нельзя перенести груз: будет ${toUsed + cargo.size}/${toCap} ячеек (переполнение).` } };
      }

      await client.query("UPDATE cargos SET trip_id=$1 WHERE id=$2", [toTrip.id, cargo.id]);
      return { status: 200, body: { ok: true } };
    });

    return res.status(result.status).json(result.body);
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: "SERVER_ERROR", message: "Внутренняя ошибка сервера" });
  }
});

// старт
(async () => {
  try {
    await initDb();
    app.listen(PORT, () => console.log(`Server started: http://localhost:${PORT}`));
  } catch (e) {
    console.error("Failed to init DB:", e);
    process.exit(1);
  }
})();
