import express, { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';

const app = express();
const PORT = parseInt(process.env.PORT || '3000', 10);
const isProd = process.env.NODE_ENV === 'production';

const DEFAULT_BACKUP_FOLDER_NAME = 'YAAD';
const SERVER_BACKUP_ROOT = path.join(os.tmpdir(), 'yaad_server_backups');

function getSafeFolderDir() {
  const cleaned = DEFAULT_BACKUP_FOLDER_NAME;
  const dirPath = path.resolve(SERVER_BACKUP_ROOT, cleaned);
  return {
    folderName: cleaned,
    dirPath,
    filePath: path.join(dirPath, 'yaad_backup.json'),
  };
}

function ensureBackupFolder() {
  const info = getSafeFolderDir();
  try {
    if (!fs.existsSync(info.dirPath)) {
      fs.mkdirSync(info.dirPath, { recursive: true });
    }
  } catch (err) {
    console.warn('[Server] Could not create backup folder:', err);
  }
  return info;
}

ensureBackupFolder();

app.use(express.json({ limit: '15mb' }));

// Health check endpoint
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', time: Date.now(), folder: DEFAULT_BACKUP_FOLDER_NAME });
});

// Origin / Referer-restricted Firebase Configuration endpoint (prevents exposing keys in public repository bundles)
app.get('/api/firebase-config', (req: Request, res: Response) => {
  const origin = String(req.headers.origin || req.headers.referer || '');
  const host = String(req.headers.host || '');
  const isAllowedOrigin =
    !origin ||
    origin.includes('localhost') ||
    origin.includes('127.0.0.1') ||
    origin.includes('.run.app') ||
    origin.includes('enikkhah.github.io') ||
    origin.startsWith('capacitor://') ||
    origin.startsWith('http://') ||
    origin.startsWith('https://') ||
    host.includes('localhost') ||
    host.includes('.run.app');

  if (!isAllowedOrigin) {
    res.status(403).json({ ok: false, error: 'Unauthorized origin for Firebase configuration' });
    return;
  }

  try {
    const oAuthClientId =
      process.env.VITE_GOOGLE_CLIENT_ID ||
      process.env.VITE_FIREBASE_OAUTH_CLIENT_ID ||
      process.env.VITE_GOOGLE_ANDROID_CLIENT_ID ||
      '';

    // 1. Prefer environment variables if configured
    if (process.env.VITE_FIREBASE_API_KEY && process.env.VITE_FIREBASE_PROJECT_ID) {
      res.json({
        ok: true,
        config: {
          apiKey: process.env.VITE_FIREBASE_API_KEY,
          authDomain:
            process.env.VITE_FIREBASE_AUTH_DOMAIN ||
            `${process.env.VITE_FIREBASE_PROJECT_ID}.firebaseapp.com`,
          projectId: process.env.VITE_FIREBASE_PROJECT_ID,
          storageBucket:
            process.env.VITE_FIREBASE_STORAGE_BUCKET ||
            `${process.env.VITE_FIREBASE_PROJECT_ID}.firebasestorage.app`,
          messagingSenderId: process.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
          appId: process.env.VITE_FIREBASE_APP_ID || '',
          oAuthClientId,
        },
      });
      return;
    }

    // 2. Fallback to server-side gitignored firebase-applet-config.json (never committed to public Git repo)
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      const raw = fs.readFileSync(configPath, 'utf-8');
      const parsed = JSON.parse(raw);
      res.json({
        ok: true,
        config: {
          ...parsed,
          oAuthClientId: parsed.oAuthClientId || oAuthClientId,
        },
      });
      return;
    }

    res.json({
      ok: Boolean(oAuthClientId),
      config: oAuthClientId ? { oAuthClientId } : null,
      message: 'Firebase config not configured on server',
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: 'Failed to load Firebase config' });
  }
});

// Get latest backup from local YAAD folder
app.get('/api/local-folder-backup', (_req: Request, res: Response) => {
  try {
    const info = ensureBackupFolder();
    if (!fs.existsSync(info.filePath)) {
      res.status(404).json({ ok: false, message: `No backup file in ${info.folderName} folder yet` });
      return;
    }
    const raw = fs.readFileSync(info.filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    res.json({ ok: true, folder: info.folderName, backup: parsed });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || 'Failed to read local folder backup' });
  }
});

// Save backup to local YAAD folder
app.post('/api/local-folder-backup', (req: Request, res: Response) => {
  try {
    const payload = req.body;
    if (!payload || typeof payload !== 'object') {
      res.status(400).json({ ok: false, error: 'Invalid backup payload' });
      return;
    }
    const info = ensureBackupFolder();
    fs.writeFileSync(info.filePath, JSON.stringify(payload, null, 2), 'utf-8');
    res.json({
      ok: true,
      folder: info.folderName,
      filePath: `${info.folderName}/yaad_backup.json`,
      updatedAt: payload.updatedAt || Date.now(),
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || 'Failed to write local folder backup' });
  }
});

// Server-side Hybrid Voice Assistant NLU route (keeps GEMINI_API_KEY strictly on server)
app.post('/api/voice-assistant', async (req: Request, res: Response) => {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    res.status(503).json({
      ok: false,
      error: 'GEMINI_API_KEY_NOT_CONFIGURED',
      message: 'Cloud voice AI key is not configured on this server; using offline assistant.',
    });
    return;
  }

  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const transcript = typeof body.transcript === 'string' ? body.transcript.trim().slice(0, 1200) : '';
    const language = body.language === 'en' ? 'en' : 'fa';
    if (!transcript) {
      res.status(400).json({ ok: false, error: 'Transcript is required' });
      return;
    }

    const jalaliNow = body.jalaliNow && typeof body.jalaliNow === 'object' ? body.jalaliNow : null;
    const gregorianNow = body.gregorianNow && typeof body.gregorianNow === 'object' ? body.gregorianNow : null;
    const rawSavedLocs = Array.isArray(body.savedLocations) ? body.savedLocations.slice(0, 80) : [];
    const savedLocations = rawSavedLocs
      .filter((loc: any) => loc && typeof loc.id === 'string' && typeof loc.title === 'string')
      .map((loc: any) => ({
        id: String(loc.id).slice(0, 80),
        title: String(loc.title).trim().slice(0, 100),
      }));

    const rawHistory = Array.isArray(body.conversationHistory) ? body.conversationHistory.slice(-8) : [];
    const conversationHistory = rawHistory
      .filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
      .map((m: any) => ({
        role: m.role,
        text: String(m.text).trim().slice(0, 400),
      }));

    const currentDraft = body.currentDraft && typeof body.currentDraft === 'object' ? body.currentDraft : null;

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const systemInstruction = [
      'You are the intelligent voice-entry parser for the YAAD app (یاد), which manages 4 item types:',
      '1. "reminder": timed reminders OR geofence location-triggered reminders linked to a saved place.',
      '2. "location": saving a geographic place (usually current GPS coordinates or a named place, optionally with geofence alert).',
      '3. "occasion": birthdays, wedding anniversaries, relationship anniversaries, memorials, family/work/custom annual dates.',
      '4. "idea": capturing an idea, note, or brainstorm (with optional reminder).',
      'Analyze the user utterance (plus conversationHistory & currentDraft if this is a follow-up answer) and return structured JSON.',
      'Rules:',
      '- Preserve any previously filled fields from currentDraft unless the user explicitly changes them.',
      '- If user wants a reminder when arriving/leaving a place that matches one of savedLocations, set intent="reminder", matchedSavedLocationId & matchedSavedLocationTitle, triggerOn ("enter" or "exit"), and radius (default 150).',
      '- If user wants to save the current place ("اینجا رو ذخیره کن", "این مکان رو به اسم X ثبت کن", "save here as X"), set intent="location" and useCurrentGps=true.',
      '- If user mentions birthday/anniversary/memorial/occasion, set intent="occasion". If month/day is missing, include "occasion_date" in missingFields and ask a short friendly follow-up question in the user language.',
      '- If intent="reminder" and NEITHER an explicit/relative date/time NOR a matchedSavedLocationId is provided, include "time_or_location" in missingFields and ask a short follow-up question with helpful quickOptions.',
      '- Keep all followUpQuestion and quickOptions concise, natural, and in the user language ("fa" = Persian, "en" = English).',
      '- For dates in Persian ("fa"), prefer calendar="jalali" with Jalali year/month/day based on jalaliNow.',
    ].join('\n');

    const promptPayload = JSON.stringify({
      language,
      jalaliNow,
      gregorianNow,
      savedLocations,
      conversationHistory,
      currentDraft,
      latestUserUtterance: transcript,
    });

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: promptPayload,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            intent: { type: Type.STRING },
            confidence: { type: Type.NUMBER },
            needsMoreInfo: { type: Type.BOOLEAN },
            missingFields: { type: Type.ARRAY, items: { type: Type.STRING } },
            followUpQuestion: { type: Type.STRING },
            quickOptions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  label: { type: Type.STRING },
                  replyText: { type: Type.STRING },
                },
              },
            },
            reminder: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                description: { type: Type.STRING },
                category: { type: Type.STRING },
                priorityLevel: { type: Type.INTEGER },
                hasExplicitDateTime: { type: Type.BOOLEAN },
                relativeMinutesFromNow: { type: Type.INTEGER },
                calendar: { type: Type.STRING },
                year: { type: Type.INTEGER },
                month: { type: Type.INTEGER },
                day: { type: Type.INTEGER },
                hour: { type: Type.INTEGER },
                minute: { type: Type.INTEGER },
                matchedSavedLocationId: { type: Type.STRING },
                matchedSavedLocationTitle: { type: Type.STRING },
                triggerOn: { type: Type.STRING },
                radius: { type: Type.INTEGER },
                recurrence: { type: Type.STRING },
              },
            },
            location: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                description: { type: Type.STRING },
                useCurrentGps: { type: Type.BOOLEAN },
                enableGeofence: { type: Type.BOOLEAN },
                triggerOn: { type: Type.STRING },
                radius: { type: Type.INTEGER },
                alsoCreateReminder: { type: Type.BOOLEAN },
              },
            },
            occasion: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                personName: { type: Type.STRING },
                type: { type: Type.STRING },
                calendar: { type: Type.STRING },
                solarYear: { type: Type.INTEGER },
                solarMonth: { type: Type.INTEGER },
                solarDay: { type: Type.INTEGER },
                notifyDaysBefore: { type: Type.INTEGER },
                notifyHour: { type: Type.INTEGER },
                notifyMinute: { type: Type.INTEGER },
                customNote: { type: Type.STRING },
                alsoCreateReminder: { type: Type.BOOLEAN },
              },
            },
            idea: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                content: { type: Type.STRING },
                category: { type: Type.STRING },
                attachReminder: { type: Type.BOOLEAN },
                relativeMinutesFromNow: { type: Type.INTEGER },
                calendar: { type: Type.STRING },
                year: { type: Type.INTEGER },
                month: { type: Type.INTEGER },
                day: { type: Type.INTEGER },
                hour: { type: Type.INTEGER },
                minute: { type: Type.INTEGER },
              },
            },
          },
          required: ['intent', 'needsMoreInfo', 'missingFields'],
        },
      },
    });

    const rawText = (response.text || '').trim();
    if (!rawText) {
      res.status(502).json({ ok: false, error: 'EMPTY_AI_RESPONSE' });
      return;
    }

    const parsed = JSON.parse(rawText);
    res.json({ ok: true, result: parsed });
  } catch (err: any) {
    console.error('[Server VoiceAssistant Error]:', err?.message || err);
    res.status(502).json({
      ok: false,
      error: err?.message || 'VOICE_AI_UPSTREAM_ERROR',
    });
  }
});

function ensureWavBuffer(rawBytes: Buffer, sampleRate = 24000): Buffer {
  if (rawBytes.length >= 12 && rawBytes.subarray(0, 4).toString('ascii') === 'RIFF') {
    return rawBytes;
  }
  const header = Buffer.alloc(44);
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + rawBytes.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(rawBytes.length, 40);
  return Buffer.concat([header, rawBytes]);
}

const serverTtsCache = new Map<string, { voiceName: string; audioBase64: string }>();
const MAX_SERVER_TTS_CACHE = 64;

// Server-side Neural TTS endpoint (supports Persian & English with distinct Male/Female voices)
app.post('/api/tts', async (req: Request, res: Response) => {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    res.status(503).json({
      ok: false,
      error: 'GEMINI_API_KEY_NOT_CONFIGURED',
      message: 'Cloud TTS key is not configured on this server.',
    });
    return;
  }

  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const text = typeof body.text === 'string' ? body.text.trim().slice(0, 800) : '';
    const language = body.language === 'en' ? 'en' : 'fa';
    const gender = body.gender === 'male' ? 'male' : 'female';

    if (!text) {
      res.status(400).json({ ok: false, error: 'Text is required' });
      return;
    }

    const cacheKey = `v2:${language}:${gender}:${text}`;
    const cached = serverTtsCache.get(cacheKey);
    if (cached) {
      serverTtsCache.delete(cacheKey);
      serverTtsCache.set(cacheKey, cached);
      res.json({
        ok: true,
        mimeType: 'audio/wav',
        voiceName: cached.voiceName,
        audioBase64: cached.audioBase64,
        cached: true,
      });
      return;
    }

    const ai = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const voiceName = gender === 'male' ? 'Puck' : 'Zephyr';
    const stylePrompt =
      language === 'en'
        ? gender === 'male'
          ? 'Speak in a bright, clear, crisp, natural mid-high male voice in English (not deep or bassy).'
          : 'Speak in a bright, light, clear, cheerful higher-pitched female voice in English.'
        : gender === 'male'
        ? 'Speak clearly in standard Persian (Farsi) with a bright, crisp, natural mid-high male voice (not deep or bassy).'
        : 'Speak clearly in standard Persian (Farsi) with a bright, light, gentle higher-pitched female voice.';

    const interaction = await ai.interactions.create({
      model: 'gemini-3.8-flash-lite-tts',
      input: [
        {
          type: 'text',
          text,
          annotations: [
            {
              type: 'speech_metadata',
              style: stylePrompt,
            },
          ],
        },
      ],
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [
          {
            language: language === 'en' ? 'en-US' : 'fa-IR',
            voice: voiceName,
          },
        ],
      },
    });

    const audio = interaction.output_audio;
    if (!audio?.data) {
      res.status(502).json({ ok: false, error: 'EMPTY_TTS_AUDIO' });
      return;
    }

    const rawBytes = Buffer.from(audio.data, 'base64');
    const wavBuffer = ensureWavBuffer(rawBytes);
    const audioBase64 = wavBuffer.toString('base64');

    serverTtsCache.set(cacheKey, { voiceName, audioBase64 });
    if (serverTtsCache.size > MAX_SERVER_TTS_CACHE) {
      const oldest = serverTtsCache.keys().next().value;
      if (oldest) serverTtsCache.delete(oldest);
    }

    res.json({
      ok: true,
      mimeType: 'audio/wav',
      voiceName,
      audioBase64,
    });
  } catch (err: any) {
    const errMsg = String(err?.message || err || '');
    console.error('[Server TTS Error]:', errMsg);
    if (errMsg.includes('429') || errMsg.includes('RESOURCE_EXHAUSTED') || errMsg.includes('Rate limit')) {
      res.status(429).json({
        ok: false,
        error: 'TTS_QUOTA_EXCEEDED',
        message: errMsg,
      });
      return;
    }
    res.status(502).json({
      ok: false,
      error: errMsg || 'TTS_UPSTREAM_ERROR',
    });
  }
});

async function startServer() {
  if (!isProd) {
    // Vite middleware in development
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // Production static serving
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Server] YAAD full-stack server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[Server Error] Failed to start server:', err);
});
