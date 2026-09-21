const { neon } = require('@neondatabase/serverless');

function firstHeaderValue(value) {
  return value?.split(',')[0]?.trim() || null;
}

function headerValue(headers, name) {
  return headers[name] || headers[name.toLowerCase()] || null;
}

function getVisitorIp(headers) {
  return firstHeaderValue(headerValue(headers, 'x-forwarded-for'))
    || firstHeaderValue(headerValue(headers, 'x-real-ip'))
    || firstHeaderValue(headerValue(headers, 'x-vercel-forwarded-for'))
    || firstHeaderValue(headerValue(headers, 'cf-connecting-ip'))
    || firstHeaderValue(headerValue(headers, 'true-client-ip'))
    || null;
}

function fetchWithTimeout(url, options = {}, ms = 4000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ms);
  return fetch(url, { ...options, signal: controller.signal })
    .finally(() => clearTimeout(timeout));
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); }
      catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

// Turn GPS coordinates into an area/locality name (e.g. "Karol Bagh").
async function reverseGeocode(lat, lon) {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json&zoom=16&addressdetails=1`;
    const res = await fetchWithTimeout(url, {
      headers: { 'User-Agent': 'ss_pro-visitor-tracker/1.0 (contact: siddscoder@gmail.com)' },
    }, 4000);
    if (res.ok) {
      const data = await res.json();
      const a = data.address || {};
      const area = a.suburb || a.neighbourhood || a.city_district || a.residential
        || a.quarter || a.village || a.town || null;
      const city = a.city || a.town || a.state_district || a.county || null;
      return {
        area,
        city,
        country: a.country || null,
        display: data.display_name || null,
        source: 'nominatim',
      };
    }
    console.log('GEO_REVERSE_ERROR nominatim:', res.status, res.statusText);
  } catch (e) {
    console.log('GEO_REVERSE_ERROR nominatim:', e.message);
  }

  // Fallback: BigDataCloud (no key required).
  try {
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`;
    const res = await fetchWithTimeout(url, {}, 4000);
    if (res.ok) {
      const data = await res.json();
      return {
        area: data.locality || data.city || null,
        city: data.city || data.principalSubdivision || null,
        country: data.countryName || null,
        display: [data.locality, data.city, data.principalSubdivision, data.countryName]
          .filter(Boolean).join(', ') || null,
        source: 'bigdatacloud',
      };
    }
    console.log('GEO_REVERSE_ERROR bigdatacloud:', res.status, res.statusText);
  } catch (e) {
    console.log('GEO_REVERSE_ERROR bigdatacloud:', e.message);
  }

  return null;
}

async function saveToNeon(row) {
  if (!process.env.DATABASE_URL) {
    console.log('NEON_SKIP: DATABASE_URL not set');
    return;
  }
  try {
    const sql = neon(process.env.DATABASE_URL);
    await sql`
      CREATE TABLE IF NOT EXISTS visits (
        id         SERIAL PRIMARY KEY,
        area       TEXT,
        city       TEXT,
        country    TEXT,
        lat        DOUBLE PRECISION,
        lon        DOUBLE PRECISION,
        accuracy   DOUBLE PRECISION,
        ip         TEXT,
        user_agent TEXT,
        created_at TIMESTAMPTZ DEFAULT now()
      )
    `;
    await sql`
      INSERT INTO visits (area, city, country, lat, lon, accuracy, ip, user_agent)
      VALUES (${row.area}, ${row.city}, ${row.country}, ${row.lat}, ${row.lon},
              ${row.accuracy}, ${row.ip}, ${row.userAgent})
    `;
  } catch (e) {
    console.log('NEON_ERROR:', e.message);
  }
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'method-not-allowed' });
    return;
  }

  const body = await readJsonBody(req);
  const ip = getVisitorIp(req.headers) || 'unknown';
  const userAgent = req.headers['user-agent'] || 'unknown';
  const time = new Date().toISOString();

  // Visitor denied permission or GPS unavailable — nothing to geocode.
  if (body.error || body.lat == null || body.lon == null) {
    console.log('VISITOR_GPS_UNAVAILABLE', {
      reason: body.error || 'no-coordinates',
      ip,
      userAgent,
      time,
    });
    res.status(200).json({ ok: false, reason: body.error || 'no-coordinates' });
    return;
  }

  const lat = Number(body.lat);
  const lon = Number(body.lon);
  const accuracy = body.accuracy != null ? Number(body.accuracy) : null;

  const geo = await reverseGeocode(lat, lon);

  const record = {
    area: geo?.area || 'unknown',
    city: geo?.city || 'unknown',
    country: geo?.country || 'unknown',
    lat,
    lon,
    accuracy,
    ip,
    userAgent,
  };

  // 1) Vercel logs
  console.log('VISITOR_GPS', {
    ...record,
    coordinates: `${lat}, ${lon}`,
    accuracyMeters: accuracy,
    display: geo?.display || 'unknown',
    geoSource: geo?.source || 'none',
    time,
  });

  // 2) Neon (permanent)
  await saveToNeon(record);

  res.status(200).json({
    ok: true,
    area: record.area,
    city: record.city,
    country: record.country,
    accuracy,
  });
};
