/**
 * Edge TTS Vercel Serverless Function
 * 国内可访问的微软 Edge TTS 代理（替代被墙的 Cloudflare Workers）
 *
 * 部署后 URL 格式：https://你的项目名.vercel.app/api/tts
 * 在 HTML 中设置 _TTS_WORKER_URL 为该 URL（不含 /api/tts）
 */

const API_KEY = process.env.TTS_API_KEY || 'shanhejin2026';
const TOKEN_REFRESH_BEFORE_EXPIRY = 3 * 60;
const DEFAULT_VOICE = 'zh-CN-XiaoxiaoNeural';
const DEFAULT_SPEED = 1.0;
const DEFAULT_PITCH = 1.0;

let tokenInfo = { endpoint: null, token: null, expiredAt: null };

// ===== Vercel Serverless Function 入口 =====
export default async function handler(req, res) {
  // CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key');
  res.setHeader('Access-Control-Max-Age', '86400');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.url === '/' || req.url === '/api/tts') {
    return res.status(200).send('Edge TTS Vercel is running. Use POST /api/tts');
  }

  if (req.url.includes('/v1/audio/speech') || req.url === '/api/tts' || req.method === 'POST') {
    return handleTTSRequest(req, res);
  }

  return res.status(404).json({ error: 'Not Found' });
}

async function handleTTSRequest(req, res) {
  // 验证 API Key
  const authHeader = req.headers['authorization'] || req.headers['x-api-key'] || '';
  const apiKey = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : authHeader;
  if (API_KEY && apiKey !== API_KEY) {
    return res.status(401).json({ error: { message: 'Invalid API key', code: 'invalid_api_key' } });
  }

  try {
    const { input, voice = DEFAULT_VOICE, speed = DEFAULT_SPEED, pitch = DEFAULT_PITCH } = req.body || {};

    if (!input || !input.trim()) {
      return res.status(400).json({ error: { message: 'input is required', code: 'invalid_request' } });
    }

    validateParameterRange('speed', speed, 0.5, 2.0);
    validateParameterRange('pitch', pitch, 0.5, 2.0);

    const rate = calculateRate(speed);
    const numPitch = calculatePitch(pitch);
    const audioBuffer = await getVoice(
      input, voice,
      rate >= 0 ? `+${rate}%` : `${rate}%`,
      numPitch >= 0 ? `+${numPitch}%` : `${numPitch}%`,
      '+0%', 'general',
      'audio-24khz-48kbitrate-mono-mp3'
    );

    res.setHeader('Content-Type', 'audio/mpeg');
    return res.status(200).send(audioBuffer);
  } catch (error) {
    console.error('TTS Error:', error.message);
    return res.status(500).json({ error: { message: error.message, code: 'edge_tts_error' } });
  }
}

function validateParameterRange(name, value, min, max) {
  if (value < min || value > max) throw new Error(`${name} must be between ${min} and ${max}`);
}

function calculateRate(speed) { return parseInt(String((parseFloat(speed) - 1.0) * 100)); }
function calculatePitch(pitch) { return parseInt(String((parseFloat(pitch) - 1.0) * 100)); }

// ===== 微软 Edge TTS 核心逻辑 =====

async function getVoice(text, voiceName, rate, pitch, volume, style, outputFormat) {
  const chunks = text.trim().split("\n");
  const audioBuffers = await Promise.all(
    chunks.map(chunk => getAudioChunk(chunk, voiceName, rate, pitch, volume, style, outputFormat))
  );
  // 合并所有 Buffer
  const totalLength = audioBuffers.reduce((sum, buf) => sum + buf.length, 0);
  const result = Buffer.concat(audioBuffers, totalLength);
  return result;
}

async function getAudioChunk(text, voiceName, rate, pitch, volume, style, outputFormat) {
  const endpoint = await getEndpoint();
  const url = `https://${endpoint.r}.tts.speech.microsoft.com/cognitiveservices/v1`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Authorization": endpoint.t,
      "Content-Type": "application/ssml+xml",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36 Edg/127.0.0.0",
      "X-Microsoft-OutputFormat": outputFormat,
    },
    body: getSsml(text, voiceName, rate, pitch, volume, style),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Edge TTS API error: ${response.status} ${errorText}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

function getSsml(text, voiceName, rate, pitch, volume, style) {
  return `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>
    <voice name='${voiceName}'>
      <prosody rate='${rate}' pitch='${pitch}' volume='${volume}'>
        <mstts:express-as style='${style}'>${escapeXml(text)}</mstts:express-as>
      </prosody>
    </voice>
  </speak>`;
}

function escapeXml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

// ===== Token 管理 =====

async function getEndpoint() {
  const now = Date.now() / 1000;
  if (tokenInfo.token && tokenInfo.expiredAt && now < tokenInfo.expiredAt - TOKEN_REFRESH_BEFORE_EXPIRY) {
    return tokenInfo.endpoint;
  }

  const endpointUrl = "https://dev.microsofttranslator.com/apps/endpoint?api-version=1.0";
  const clientId = crypto.randomUUID().replace(/-/g, "");

  try {
    const response = await fetch(endpointUrl, {
      method: "POST",
      headers: {
        "Accept-Language": "zh-Hans",
        "X-ClientVersion": "4.0.530a 5fe1dc6c",
        "X-UserId": "0f04d16a175c411e",
        "X-HomeGeographicRegion": "zh-Hans-CN",
        "X-ClientTraceId": clientId,
        "X-MT-Signature": await sign(endpointUrl),
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36 Edg/127.0.0.0",
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": "0",
      },
    });

    if (!response.ok) throw new Error(`获取 Endpoint 失败: ${response.status}`);

    const data = await response.json();
    const jwt = data.t.split(".")[1];
    const decodedJwt = JSON.parse(Buffer.from(jwt, 'base64').toString('utf-8'));

    tokenInfo = { endpoint: data, token: data.t, expiredAt: decodedJwt.exp };
    return data;
  } catch (error) {
    if (tokenInfo.token) return tokenInfo.endpoint;
    throw error;
  }
}

async function sign(urlStr) {
  const url = urlStr.split("://")[1];
  const encodedUrl = encodeURIComponent(url);
  const uuidStr = uuid();
  const formattedDate = dateFormat();
  const bytesToSign = `MSTranslatorAndroidApp${encodedUrl}${formattedDate}${uuidStr}`.toLowerCase();
  const decode = Buffer.from("oik6PdDdMnOXemTbwvMn9de/h9lFnfBaCWbGMMZqqoSaQaqUOqjVGm5NqsmjcBI1x+sS9ugjB55HEJWRiFXYFw==", "base64");
  const signData = await hmacSha256(decode, bytesToSign);
  const signBase64 = signData.toString('base64');
  return `MSTranslatorAndroidApp::${signBase64}::${formattedDate}::${uuidStr}`;
}

function dateFormat() {
  return (new Date()).toUTCString().replace(/GMT/, "").trim() + " GMT";
}

async function hmacSha256(key, data) {
  const cryptoKey = await crypto.subtle.importKey(
    "raw", key,
    { name: "HMAC", hash: { name: "SHA-256" } },
    false, ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(data));
  return Buffer.from(signature);
}

function uuid() { return crypto.randomUUID().replace(/-/g, ""); }
