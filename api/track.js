function firstHeaderValue(value) {
  return value?.split(',')[0]?.trim() || null;
}

function isInternalRequest(userAgent) {
  const agent = userAgent.toLowerCase();
  return agent.startsWith('vercel-') || agent.includes('vercel-favicon');
}

function fetchWithTimeout(url, ms = 3000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ms);

  return fetch(url, { signal: controller.signal }).finally(() => {
    clearTimeout(timeout);
  });
}

async function getGeoData(ip) {
  try {
    const res = await fetchWithTimeout(`https://ipwho.is/${ip}`, 3000);
    if (res.ok) {
      const data = await res.json();
      if (data.success && data.city) {
        return {
          city: data.city,
          region: data.region,
          country: data.country,
          isp: data.connection?.isp || 'unknown',
          timezone: data.timezone?.id || 'unknown',
          lat: data.latitude,
          lon: data.longitude,
          source: 'ipwho.is',
        };
      }
    }
  } catch (e) {
    console.log('GEO_API_ERROR ipwho.is:', e.message);
  }

  try {
    const res = await fetchWithTimeout(`https://ipapi.co/${ip}/json/`, 3000);
    if (res.ok) {
      const data = await res.json();
      if (data.city) {
        return {
          city: data.city,
          region: data.region,
          country: data.country_name,
          isp: data.org || 'unknown',
          timezone: data.timezone || 'unknown',
          lat: data.latitude,
          lon: data.longitude,
          source: 'ipapi.co',
        };
      }
    }
  } catch (e) {
    console.log('GEO_API_ERROR ipapi.co:', e.message);
  }

  return null;
}

module.exports = async function handler(req, res) {
  const userAgent = req.headers['user-agent'] || 'unknown';

  if (isInternalRequest(userAgent)) {
    res.status(204).end();
    return;
  }

  const ip = firstHeaderValue(req.headers['x-forwarded-for']);
  const path = req.headers.referer || req.url || 'unknown';
  const vercelRequestId = req.headers['x-vercel-id'] || 'unknown';
  const time = new Date().toISOString();

  let city = req.headers['x-vercel-ip-city'] ? decodeURIComponent(req.headers['x-vercel-ip-city']) : 'unknown';
  let region = req.headers['x-vercel-ip-country-region'] || 'unknown';
  let country = req.headers['x-vercel-ip-country'] || 'unknown';
  let isp = 'unknown';
  let timezone = 'unknown';
  let lat = 'unknown';
  let lon = 'unknown';
  let source = 'vercel-headers';

  if (ip) {
    const geo = await getGeoData(ip);
    if (geo) {
      city = geo.city;
      region = geo.region;
      country = geo.country;
      isp = geo.isp;
      timezone = geo.timezone;
      lat = geo.lat;
      lon = geo.lon;
      source = geo.source;
    }
  }

  console.log('VISITOR_LOCATION', {
    city,
    region,
    country,
    isp,
    timezone,
    coordinates: lat !== 'unknown' ? `${lat}, ${lon}` : 'unknown',
    ip: ip || 'unknown',
    path,
    userAgent,
    vercelRequestId,
    source,
    time,
  });

  res.status(204).end();
};
