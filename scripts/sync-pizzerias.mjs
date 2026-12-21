import fs from "node:fs";
import path from "node:path";

const PLACES_PATH = path.resolve("places.json");
const OVERPASS_URLS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter"
];

// Use Wisconsin's bounding box (much faster & more reliable than area lookup)
const OVERPASS_QUERY = `
[out:json][timeout:45];
(
  node["amenity"="restaurant"]["cuisine"~"pizza",i](42.49,-92.89,47.08,-86.80);
  way["amenity"="restaurant"]["cuisine"~"pizza",i](42.49,-92.89,47.08,-86.80);
  node["amenity"="fast_food"]["cuisine"~"pizza",i](42.49,-92.89,47.08,-86.80);
);
out center tags;
`;

function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function slugify(str) {
  return String(str)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function guessBusinessType(name) {
  const n = name.toLowerCase();
  const chains = [
    "domino's", "dominos", "papa john", "pizza hut", "little caesars",
    "toppers", "rosati", "lou malnati", "gino's east", "pizza ranch",
    "marco's", "marcos", "casey's", "papa murphy", "mod pizza", "blaze pizza"
  ];
  if (chains.some((c) => n.includes(c))) return "chain";
  const localMulti = [
    "glass nickel", "ian's pizza", "salvatore", "sugar river", "novanta",
    "rocky rococo", "falbo", "cranky pat", "wild tomato", "polito's"
  ];
  if (localMulti.some((c) => n.includes(c))) return "local-multi";
  return "local";
}

async function run() {
  const existing = JSON.parse(fs.readFileSync(PLACES_PATH, "utf8"));
  const existingIds = new Set(existing.map((p) => p.id));

  console.log(`Loaded ${existing.length} existing pizzerias.`);
  console.log("Querying OpenStreetMap Overpass API for Wisconsin...");

  let data = null;
  let lastError = null;

  for (const url of OVERPASS_URLS) {
    try {
      console.log(`Trying ${url}...`);
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Accept": "application/json",
          "User-Agent": "WisconsinSliceMap/1.0 (https://github.com/catman101/wisconsin-slice-map)"
        },
        body: "data=" + encodeURIComponent(OVERPASS_QUERY)
      });

      if (!res.ok) {
        throw new Error(`Overpass API returned ${res.status}`);
      }

      const rawText = await res.text();
      if (!rawText.trim().startsWith("{")) {
        throw new Error("Server returned XML/HTML instead of JSON (mirror busy)");
      }

      data = JSON.parse(rawText);
      console.log(`Successfully fetched data from ${url}`);
      break;
    } catch (err) {
      console.warn(`Failed with ${url}: ${err.message}`);
      lastError = err;
    }
  }

  if (!data) {
    console.warn("All Overpass mirrors were temporarily busy. Keeping existing places.json unchanged.");
    return;
  }

  const elements = data.elements || [];
  let added = 0;

  for (const el of elements) {
    const tags = el.tags || {};
    const name = tags.name?.trim();
    const lat = el.lat ?? el.center?.lat;
    const lng = el.lon ?? el.center?.lon;
    if (!name || lat == null || lng == null) continue;

    // Deduplicate: skip if same/similar name exists within 150 meters
    const isDuplicate = existing.some((p) => {
      const dist = haversineMeters(p.lat, p.lng, lat, lng);
      const sameName =
        p.name.toLowerCase().includes(name.toLowerCase()) ||
        name.toLowerCase().includes(p.name.toLowerCase());
      return dist < 150 && sameName;
    });
    if (isDuplicate) continue;

    const city = tags["addr:city"] || "Wisconsin";
    const street = [tags["addr:housenumber"], tags["addr:street"]]
      .filter(Boolean)
      .join(" ");
    const address = street
      ? `${street}, ${city}, WI ${tags["addr:postcode"] || ""}`.trim()
      : `${city}, WI`;

    let id = `${slugify(name)}-${slugify(city)}`;
    if (existingIds.has(id)) id = `${id}-${el.id}`;
    existingIds.add(id);

    existing.push({
      id,
      name,
      city,
      businessType: guessBusinessType(name),
      lat: Number(lat.toFixed(4)),
      lng: Number(lng.toFixed(4)),
      address,
      phone: tags.phone || tags["contact:phone"] || "Not listed",
      hours: tags.opening_hours || "Call for hours",
      styles: ["Pizza"],
      menuUrl:
        tags.website ||
        tags["contact:website"] ||
        `https://www.google.com/search?q=${encodeURIComponent(name + " " + city + " WI")}`,
      facebookUrl:
        tags["contact:facebook"] ||
        `https://www.facebook.com/search/top?q=${encodeURIComponent(name + " " + city + " WI")}`,
      reviews: []
    });
    added++;
  }

  if (added > 0) {
    fs.writeFileSync(PLACES_PATH, JSON.stringify(existing, null, 2) + "\n", "utf8");
    console.log(`Added ${added} new pizzerias to places.json (total: ${existing.length}).`);
  } else {
    console.log("No new pizzerias found. places.json unchanged.");
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
