import 'dotenv/config';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { GoogleGenAI } from '@google/genai';
import OBSWebSocket from 'obs-websocket-js';
import tmi from 'tmi.js';
import { WebSocketServer } from 'ws';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const VEX_MODEL = process.env.VEX_MODEL || 'gemini-3.5-flash';
const ZUZU_MODEL = process.env.ZUZU_MODEL || 'gemini-3.5-flash-lite';
const ARCHIVIST_MODEL = process.env.ARCHIVIST_MODEL || 'gemini-3.5-flash-lite';

const OBS_URL = process.env.OBS_WEBSOCKET_URL || 'ws://127.0.0.1:4455';
const OBS_PASSWORD = process.env.OBS_WEBSOCKET_PASSWORD || '';
const OBS_SOURCE = process.env.OBS_SOURCE_NAME || 'NS-OpenGOAL';

const VEX_VOICE = process.env.VEX_VOICE || 'am_fenrir';
const ZUZU_VOICE = process.env.ZUZU_VOICE || 'af_heart';
const OVERLAY_PORT = Number(process.env.OVERLAY_PORT || 3777);
const TTS_URL = process.env.TTS_URL || 'http://127.0.0.1:8880/tts';
console.log('[TTS] Endpoint:', TTS_URL);

const DATA_DIR = path.resolve('.');
const KNOWLEDGE_PATH = path.join(DATA_DIR, 'Jak Master Knowledge Base.md');
const VEX_PATH = path.join(DATA_DIR, 'agents', 'vex.md');
const ZUZU_PATH = path.join(DATA_DIR, 'agents', 'zuzu.md');
const MEMORY_PATH = path.join(DATA_DIR, 'memory.json');
const OVERLAY_PATH = path.join(DATA_DIR, 'overlay.html');

const obs = new OBSWebSocket();
let obsConnected = false;

const TWITCH_CHANNEL = process.env.TWITCH_CHANNEL || '';
const chatBuffer = [];
const MAX_CHAT_MESSAGES = 10;
let lastMentionTrigger = 0;

const micBuffer = [];
const MAX_MIC_LINES = 6;
let lastVoiceTrigger = 0;

const overlayClients = new Set();

function startOverlayServer(onVoiceInput, onShutdown, clearVoiceQueue) {
  const server = http.createServer(async (req, res) => {
    if (req.url === '/shutdown') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, message: 'Shutting down cleanly...' }));
      if (onShutdown) onShutdown();
      return;
    }
    if (req.method === 'POST' && req.url === '/mic') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        try {
          const { text } = JSON.parse(body || '{}');
          const clean = (text ?? '').trim();
          if (clean) {
            micBuffer.push(`Poly (Mic): ${clean}`);
            if (micBuffer.length > MAX_MIC_LINES) micBuffer.shift();
            console.log(`[Mic] ${clean}`);

            const handledCommand = handleVoiceCommand(clean, clearVoiceQueue);
            if (!handledCommand && Date.now() >= quietUntil && shouldRespondToVoice(clean)) {
              const now = Date.now();
              if (now - lastVoiceTrigger > 5000) {
                lastVoiceTrigger = now;
                onVoiceInput(`[Voice] ${clean}`);
              }
            }
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        } catch {
          res.writeHead(400);
          res.end('Bad JSON');
        }
      });
      return;
    }

    if (req.url === '/' || req.url === '/overlay.html') {
      const html = await fs.readFile(OVERLAY_PATH, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws) => {
    overlayClients.add(ws);
    ws.on('close', () => overlayClients.delete(ws));
  });

  server.listen(OVERLAY_PORT, '127.0.0.1', () => {
    console.log(`[Overlay] Ready at http://127.0.0.1:${OVERLAY_PORT}`);
  });

  return { server, wss };
}

  let quietUntil = 0;

const NUMBER_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  twenty: 20, thirty: 30
};

function parseMinutesFromText(text) {
  const digitMatch = text.match(/\b(\d{1,2})\s*(?:min|mins|minute|minutes)\b/i);
  if (digitMatch) {
    const n = Number(digitMatch[1]);
    return n > 0 && n <= 120 ? n : null;
  }

  const wordRegex = new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join('|')})\\s*(?:min|mins|minute|minutes)\\b`, 'i');
  const wordMatch = text.match(wordRegex);
  if (wordMatch) {
    return NUMBER_WORDS[wordMatch[1].toLowerCase()] ?? null;
  }

  return null;
}

function handleVoiceCommand(text, clearVoiceQueue) {
  const clean = text.trim();
  if (!clean) return false;

  const isResume =
    /\b(start listening|resume listening|resume voice|you can talk again|talk again|unpause companions)\b/i.test(clean) ||
    /\b(vex|zuzu|co-?hosts?|companions)\b.*\b(resume|listen again|come back)\b/i.test(clean);
    
  if (isResume) {
    quietUntil = 0;
    console.log('[Voice Command] Resumed quiet mode; voice, chat mentions, and auto-watch can trigger again.');
    return true;
  }

  const mins = parseMinutesFromText(clean);
  const wantsQuiet =
    mins !== null ||
    /\b(stop listening|pause listening|stop talking|be quiet|stay quiet|quiet mode|mute yourselves)\b/i.test(clean) ||
    /\b(vex|zuzu|co-?hosts?|companions)\b.*\b(stop listening|stop talking|be quiet|quiet)\b/i.test(clean);

  if (wantsQuiet) {
    const durationMins = mins ?? 10;
    quietUntil = Date.now() + durationMins * 60 * 1000;
    if (clearVoiceQueue) clearVoiceQueue();
    console.log(`[Voice Command] True quiet enabled for ${durationMins} minute(s).`);
    return true;
  }
}

  function clearVoiceQueue() {
    for (let i = pendingQueue.length - 1; i >= 0; i--) {
      if (typeof pendingQueue[i] === 'string' && pendingQueue[i].startsWith('[Voice]')) {
        pendingQueue.splice(i, 1);
      }
    }
  }

  function shouldRespondToVoice(text) {
    const clean = text.trim();
    const wordCount = clean.split(/\s+/).length;
    if (!clean || wordCount < 2) return false;

    const directAddress = /\b(vex|zuzu|you guys|y'all|yall|co-?hosts?)\b/i.test(clean);
    const isQuestion =
      clean.endsWith('?') ||
      /^(what|how|why|when|where|who|did you|can you|do you|should we|is that)\b/i.test(clean);
    const streamReactionCue =
      /\b(frick|fricked|bulldicks?|nut?|ball|eye ball|eye sack|eye suck|balls?|eyes?|died|death|messed up|reset|bad run|no way)\b/i.test(clean);

    return directAddress || isQuestion || streamReactionCue;
  }

async function speakInOverlay(speaker, text, voiceId) {
  if (overlayClients.size === 0) return;

  try {
    const res = await fetch(TTS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice: voiceId, speed: 1.0 })
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    if (res.status === 204) return;

    const wavBuffer = Buffer.from(await res.arrayBuffer());
    console.log(`[TTS] ${speaker} audio ready (${voiceId})!`);

    const payload = JSON.stringify({
      type: 'speak',
      speaker,
      text,
      audioBase64: wavBuffer.toString('base64')
    });

    for (const client of overlayClients) {
      if (client.readyState === 1) {
        client.send(payload);
      }
    }
  } catch (err) {
    console.log(`[TTS] Failed for ${speaker} (${voiceId}): ${err.message}`, err.cause ?? '');
  }
}

function connectTwitchChat(onMention) {
  if (!TWITCH_CHANNEL) {
    console.log('[Twitch] No TWITCH_CHANNEL set; chat buffer disabled.');
    return null;
  }

  const client = new tmi.Client({
    channels: [TWITCH_CHANNEL]
  });

  client.on('message', (_channel, tags, message, self) => {
    if (self) return;
    const username = tags['display-name'] || tags.username || 'viewer';
    const cleanMsg = message.trim();
    if (!cleanMsg) return;

    const displayLabel = username.toLowerCase() === 'polythepole'
      ? 'PolyThePole (Pole)'
      : username;

    chatBuffer.push(`${displayLabel}: ${cleanMsg}`);
    console.log(`[Chat Buffer] ${displayLabel}: ${cleanMsg}`);
    if (chatBuffer.length > MAX_CHAT_MESSAGES) {
      chatBuffer.shift();
    }

    if (/\b(vex|zuzu)\b/i.test(cleanMsg)) {
          const now = Date.now();
          if (now - lastMentionTrigger > 20000 && Date.now() >= quietUntil) {
            lastMentionTrigger = now;
            onMention(`Chat mentioned Vex/Zuzu: ${displayLabel} said "${cleanMsg}"`);
          }
        }
  });

  client.connect()
    .then(() => console.log(`[Twitch] Listening to #${TWITCH_CHANNEL} (last ${MAX_CHAT_MESSAGES} msgs buffered)`))
    .catch((err) => console.log(`[Twitch] Connection failed: ${err.message}`));

  return client;
}

async function connectOBS() {
  try {
    await obs.connect(OBS_URL, OBS_PASSWORD);
    obsConnected = true;
    console.log(`[OBS] Connected! Watching source: "${OBS_SOURCE}"`);
  } catch (err) {
    obsConnected = false;
    console.log(`[OBS] Not connected (${err.message}). Running in text-only mode.`);
  }
}

async function captureFrameBase64() {
  if (!obsConnected) return null;

  try {
    const { imageData } = await obs.call('GetSourceScreenshot', {
      sourceName: OBS_SOURCE,
      imageFormat: 'jpeg',
      imageWidth: 1280,
      imageCompressionQuality: 75
    });

    return imageData.replace(/^data:image\/\w+;base64,/, '');
  } catch (err) {
    console.log(`[OBS] Screenshot failed: ${err.message}`);
    return null;
  }
}

async function loadMemory() {
  try {
    const raw = await fs.readFile(MEMORY_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      character_growth: {
        vex: Array.isArray(parsed.character_growth?.vex) ? parsed.character_growth.vex : [],
        zuzu: Array.isArray(parsed.character_growth?.zuzu) ? parsed.character_growth.zuzu : []
      }
    };
  } catch {
    return {
      sessions: [],
      character_growth: { vex: [], zuzu: [] }
    };
  }
}

async function saveMemory(memory) {
  await fs.writeFile(MEMORY_PATH, JSON.stringify(memory, null, 2), 'utf8');
}

async function askAgent({ personaText, knowledgeText, memory, history, agentName, frameBase64, model }) {
  const hasRecentChat = chatBuffer.length > 0;
  const hasRecentMic = micBuffer.length > 0;
  const characterNotes = memory.character_growth?.[agentName.toLowerCase()] ?? [];

  const textPrompt = [
    `Shared Knowledge Base:\n${knowledgeText}`,
    `Evolving ${agentName} Notes:\n${characterNotes.length ? characterNotes.join('\n') : '(early days — still establishing quirks)'}`,
    `Long-Term Memory (past sessions):\n${JSON.stringify(memory.sessions.slice(-10), null, 2)}`,
    `Recent Conversation:\n${history.slice(-12).map((m) => `${m.speaker}: ${m.text}`).join('\n')}`,
    hasRecentMic
      ? `Recent Streamer Mic Chatter:\n${micBuffer.join('\n')}`
      : 'Recent Streamer Mic Chatter: (none yet)',
    hasRecentChat
      ? `Recent Twitch Chat (last ${chatBuffer.length} messages):\n${chatBuffer.join('\n')}`
      : 'Recent Twitch Chat: (none yet)',
    frameBase64
      ? `A live screenshot of Poly's game screen is attached. React to what is happening on screen (and/or what Poly or your co-host just said), or output PASS if nothing noteworthy happened.`
      : `Now write ${agentName}'s next reply (or PASS).`
  ].join('\n\n---\n\n');

  const contents = frameBase64
    ? [
        { inlineData: { mimeType: 'image/jpeg', data: frameBase64 } },
        textPrompt
      ]
    : textPrompt;

  const response = await ai.models.generateContent({
    model,
    contents,
    config: {
      systemInstruction: personaText,
      temperature: 0.9
    }
  });

  return (response.text ?? '').trim();
}

async function summarizeSession(history, existingGrowth) {
  if (history.length === 0) return null;

  const response = await ai.models.generateContent({
    model: ARCHIVIST_MODEL,
    contents: [
      'You are a continuity archivist for a stream with Poly, Vex, and Zuzu.',
      'Return ONLY valid JSON (no markdown fences) with this exact shape:',
      '{"session_bullets":"2-4 short bullet lines","vex_growth":["up to 2 short traits/running bits"],"zuzu_growth":["up to 2 short traits/running bits"]}',
      `Existing Vex notes: ${JSON.stringify(existingGrowth.vex.slice(-6))}`,
      `Existing Zuzu notes: ${JSON.stringify(existingGrowth.zuzu.slice(-6))}`,
      'Session transcript:\n' + history.map((m) => `${m.speaker}: ${m.text}`).join('\n')
    ].join('\n\n')
  });

  const rawText = (response.text ?? '').trim().replace(/^```json\s*|\s*```$/g, '');

  try {
    const parsed = JSON.parse(rawText);

    const notes = Array.isArray(parsed.session_bullets)
      ? parsed.session_bullets.map((b) => `- ${String(b).trim()}`).join('\n')
      : String(parsed.session_bullets ?? '').trim();

    return {
      sessionEntry: {
        date: new Date().toISOString(),
        notes
      },
      vexAdd: Array.isArray(parsed.vex_growth) ? parsed.vex_growth.slice(0, 2) : [],
      zuzuAdd: Array.isArray(parsed.zuzu_growth) ? parsed.zuzu_growth.slice(0, 2) : []
    };
  } catch {
    return {
      sessionEntry: {
        date: new Date().toISOString(),
        notes: rawText
      },
      vexAdd: [],
      zuzuAdd: []
    };
  }
}

async function main() {
  const [knowledgeText, vexText, zuzuText, memory] = await Promise.all([
    fs.readFile(KNOWLEDGE_PATH, 'utf8'),
    fs.readFile(VEX_PATH, 'utf8'),
    fs.readFile(ZUZU_PATH, 'utf8'),
    loadMemory()
  ]);

  console.log('[TTS] Loading local Kokoro voice model...');
  console.log(`[TTS] Ready! Vex=${VEX_VOICE}, Zuzu=${ZUZU_VOICE}`);

  const { server } = startOverlayServer(
    (voiceNote) => {
      runTurn(voiceNote);
    },
    () => gracefulExit(),
    () => clearVoiceQueue()
  );
  await connectOBS();

  const history = [];
  const rl = readline.createInterface({ input, output });
  let watchTimer = null;
  let isThinking = false;
  const pendingQueue = [];
  const isPass = (text) => !text || /^pass[.!]?$/i.test(text.trim()); // Check if the agent's response is a "pass" (no action needed)
  const SCREEN_CHECK = Symbol('screenCheck'); // Sends a special symbol to indicate a screen check turn

  async function runTurn(userMessage = null) {
    const isAutomatedTurn =
      userMessage === null ||
      (typeof userMessage === 'string' &&
        (userMessage.startsWith('[Voice]') || userMessage.startsWith('Chat mentioned ')));

    if (isAutomatedTurn && Date.now() < quietUntil) {
      return;
    }
      if (typeof userMessage === 'string' && userMessage.startsWith('[Voice]')) {
        // Remove any older queued [Voice] prompts so they always answer your latest thought
        for (let i = pendingQueue.length - 1; i >= 0; i--) {
          if (typeof pendingQueue[i] === 'string' && pendingQueue[i].startsWith('[Voice]')) {
            pendingQueue.splice(i, 1);
          }
        }
      }
      pendingQueue.push(userMessage ?? SCREEN_CHECK);

      if (isThinking) return;
      isThinking = true;

      try {
        while (pendingQueue.length > 0) {
          const nextItem = pendingQueue.shift();
          if (nextItem !== SCREEN_CHECK) {
            history.push({ speaker: 'Poly', text: nextItem });
          }

          const frameBase64 = await captureFrameBase64();

          console.time('Vex LLM');
          const vexReply = await askAgent({
            personaText: vexText,
            knowledgeText,
            memory,
            history,
            agentName: 'Vex',
            frameBase64,
            model: VEX_MODEL
          });
          console.timeEnd('Vex LLM');

          let vexTtsPromise = Promise.resolve();
          const vexSpoke = !isPass(vexReply);

          if (vexSpoke) {
            console.log(`\nVex: ${vexReply}`);
            history.push({ speaker: 'Vex', text: vexReply });
            console.time('Vex TTS');
            vexTtsPromise = speakInOverlay('Vex', vexReply, VEX_VOICE).finally(() => {
              console.timeEnd('Vex TTS');
            });
          }

          // Zuzu sees Vex's line in history while Vex's audio renders
          console.time('Zuzu LLM');
          const zuzuReply = await askAgent({
            personaText: zuzuText,
            knowledgeText,
            memory,
            history,
            agentName: 'Zuzu',
            frameBase64,
            model: ZUZU_MODEL
          });
          console.timeEnd('Zuzu LLM');

          await vexTtsPromise;

          const zuzuSpoke = !isPass(zuzuReply);
          if (zuzuSpoke) {
            console.log(`${vexSpoke ? '' : '\n'}Zuzu: ${zuzuReply}\n`);
            history.push({ speaker: 'Zuzu', text: zuzuReply });
            console.time('Zuzu TTS');
            await speakInOverlay('Zuzu', zuzuReply, ZUZU_VOICE);
            console.timeEnd('Zuzu TTS');
          } else if (vexSpoke) {
            console.log('');
          }
        }
      } finally {
        isThinking = false;
      }
    }

  const twitchClient = connectTwitchChat((contextNote) => {
    runTurn(contextNote);
  });

  let isExiting = false;

  // Exit routine that can be triggered multiple ways
  async function gracefulExit() {
    if (isExiting) return;
    isExiting = true;

    if (watchTimer) clearInterval(watchTimer);
    const result = await summarizeSession(history, memory.character_growth);
    if (result) {
      memory.sessions.push(result.sessionEntry);
      memory.character_growth.vex = [...memory.character_growth.vex, ...result.vexAdd].slice(-8);
      memory.character_growth.zuzu = [...memory.character_growth.zuzu, ...result.zuzuAdd].slice(-8);
      await saveMemory(memory);
      console.log('\nSaved session summary and character growth to memory.json.');
    }
    if (obsConnected) await obs.disconnect();
    await twitchClient?.disconnect().catch(() => {});
    server.close();
    rl.close();
    process.exit(0);
  }

  watchTimer = setInterval(() => {
    if (!isThinking && pendingQueue.length === 0) {
      runTurn(null);
    }
  }, 30000);

  console.log('\nCommands:');
  console.log('  - Type a message + Enter to talk (also sends current OBS frame)');
  console.log('  - Press Enter on a blank line to have them look at your screen right now');
  console.log('  - Type "/watch on" or "/watch off" to toggle 30s auto-screen checks');
  console.log('  - Type "exit" to save memory and quit\n');

  while (true) {
    const rawInput = await rl.question('Poly: ');
    const userInput = rawInput.trim();

    if (userInput.toLowerCase() === 'exit') {
      await gracefulExit();
    }


    if (userInput.toLowerCase() === '/watch on') {
      if (watchTimer) clearInterval(watchTimer);
      watchTimer = setInterval(() => {
        if (!isThinking && pendingQueue.length === 0) {
          runTurn(null);
        }
      }, 30000);
      continue;
    }

    if (userInput.toLowerCase() === '/watch off') {
      if (watchTimer) {
        clearInterval(watchTimer);
        watchTimer = null;
        console.log('[Auto-Watch] Disabled.\n');
      }
      continue;
    }

    await runTurn(userInput || null);
  }
}

main().catch((err) => {
  console.error('Error:', err);
  process.exit(1);
});