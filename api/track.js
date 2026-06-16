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
      console.log('GEO_API_EMPTY ipwho.is:', {
        success: data.success,
        message: data.message || 'no message',
        city: data.city || 'unknown',
        country: data.country || data.country_code || 'unknown',
      });
    } else {
      console.log('GEO_API_ERROR ipwho.is:', res.status, res.statusText);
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
      console.log('GEO_API_EMPTY ipapi.co:', {
        reason: data.reason || data.error || 'no city',
        city: data.city || 'unknown',
        country: data.country_name || data.country || 'unknown',
      });
    } else {
      console.log('GEO_API_ERROR ipapi.co:', res.status, res.statusText);
    }
  } catch (e) {
    console.log('GEO_API_ERROR ipapi.co:', e.message);
  }

  try {
    const res = await fetchWithTimeout(`https://ipinfo.io/${ip}/json`, 3000);
    if (res.ok) {
      const data = await res.json();
      if (data.city) {
        const [lat = 'unknown', lon = 'unknown'] = (data.loc || '').split(',');
        return {
          city: data.city,
          region: data.region || 'unknown',
          country: data.country || 'unknown',
          isp: data.org || 'unknown',
          timezone: data.timezone || 'unknown',
          lat,
          lon,
          source: 'ipinfo.io',
        };
      }
      console.log('GEO_API_EMPTY ipinfo.io:', {
        bogon: data.bogon || false,
        city: data.city || 'unknown',
        country: data.country || 'unknown',
      });
    } else {
      console.log('GEO_API_ERROR ipinfo.io:', res.status, res.statusText);
    }
  } catch (e) {
    console.log('GEO_API_ERROR ipinfo.io:', e.message);
  }

  try {
    const fields = 'status,message,country,regionName,city,isp,timezone,lat,lon,query';
    const res = await fetchWithTimeout(`http://ip-api.com/json/${ip}?fields=${fields}`, 3000);
    if (res.ok) {
      const data = await res.json();
      if (data.status === 'success' && data.city) {
        return {
          city: data.city,
          region: data.regionName || 'unknown',
          country: data.country || 'unknown',
          isp: data.isp || 'unknown',
          timezone: data.timezone || 'unknown',
          lat: data.lat,
          lon: data.lon,
          source: 'ip-api.com',
        };
      }
      console.log('GEO_API_EMPTY ip-api.com:', {
        status: data.status || 'unknown',
        message: data.message || 'no message',
        city: data.city || 'unknown',
        country: data.country || 'unknown',
      });
    } else {
      console.log('GEO_API_ERROR ip-api.com:', res.status, res.statusText);
    }
  } catch (e) {
    console.log('GEO_API_ERROR ip-api.com:', e.message);
  }

  return null;
}

module.exports = async function handler(req, res) {
  const userAgent = req.headers['user-agent'] || 'unknown';

  if (isInternalRequest(userAgent)) {
    res.status(204).end();
    return;
  }

  const ip = getVisitorIp(req.headers);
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
