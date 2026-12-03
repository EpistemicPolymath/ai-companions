import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { GoogleGenAI } from '@google/genai';
import OBSWebSocket from 'obs-websocket-js';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const MODEL = 'gemini-3.5-flash-lite';

const OBS_URL = process.env.OBS_WEBSOCKET_URL || 'ws://127.0.0.1:4455';
const OBS_PASSWORD = process.env.OBS_WEBSOCKET_PASSWORD || '';
const OBS_SOURCE = process.env.OBS_SOURCE_NAME || 'Game Capture';

const DATA_DIR = path.resolve('.');
const KNOWLEDGE_PATH = path.join(DATA_DIR, 'Jak Master Knowledge Base.md');
const VEX_PATH = path.join(DATA_DIR, 'agents', 'vex.md');
const ZUZU_PATH = path.join(DATA_DIR, 'agents', 'zuzu.md');
const MEMORY_PATH = path.join(DATA_DIR, 'memory.json');

const obs = new OBSWebSocket();
let obsConnected = false;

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

    // Strip "data:image/jpeg;base64," header
    return imageData.replace(/^data:image\/\w+;base64,/, '');
  } catch (err) {
    console.log(`[OBS] Screenshot failed: ${err.message}`);
    return null;
  }
}

async function loadMemory() {
  try {
    const raw = await fs.readFile(MEMORY_PATH, 'utf8');
    return JSON.parse(raw);
  } catch {
    return { sessions: [] };
  }
}

async function saveMemory(memory) {
  await fs.writeFile(MEMORY_PATH, JSON.stringify(memory, null, 2), 'utf8');
}

async function askAgent({ personaText, knowledgeText, memory, history, agentName, frameBase64 }) {
  const textPrompt = [
    `Shared Knowledge Base:\n${knowledgeText}`,
    `Long-Term Memory (past sessions):\n${JSON.stringify(memory.sessions.slice(-10), null, 2)}`,
    `Recent Conversation:\n${history.slice(-12).map((m) => `${m.speaker}: ${m.text}`).join('\n')}`,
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
    model: MODEL,
    contents,
    config: {
      systemInstruction: personaText
    }
  });

  return (response.text ?? '').trim();
}

async function summarizeSession(history) {
  if (history.length === 0) return null;

  const response = await ai.models.generateContent({
    model: MODEL,
    contents: [
      'Summarize this session into 2-4 concise bullet points focusing on gameplay moments, inside jokes, or evolving dynamics between Poly, Vex, and Zuzu. Return ONLY the bullet points.',
      history.map((m) => `${m.speaker}: ${m.text}`).join('\n')
    ].join('\n\n')
  });

  return {
    date: new Date().toISOString(),
    notes: (response.text ?? '').trim()
  };
}

async function main() {
  const [knowledgeText, vexText, zuzuText, memory] = await Promise.all([
    fs.readFile(KNOWLEDGE_PATH, 'utf8'),
    fs.readFile(VEX_PATH, 'utf8'),
    fs.readFile(ZUZU_PATH, 'utf8'),
    loadMemory()
  ]);

  await connectOBS();

  const history = [];
  const rl = readline.createInterface({ input, output });
  let watchTimer = null;
  let isThinking = false;

  async function runTurn(userMessage = null) {
    if (isThinking) return;
    isThinking = true;

    try {
      if (userMessage) {
        history.push({ speaker: 'Poly', text: userMessage });
      }

      const frameBase64 = await captureFrameBase64();

      const vexReply = await askAgent({
        personaText: vexText,
        knowledgeText,
        memory,
        history,
        agentName: 'Vex',
        frameBase64
      });

      if (vexReply && vexReply !== 'PASS') {
        console.log(`\nVex: ${vexReply}`);
        history.push({ speaker: 'Vex', text: vexReply });
      }

      const zuzuReply = await askAgent({
        personaText: zuzuText,
        knowledgeText,
        memory,
        history,
        agentName: 'Zuzu',
        frameBase64
      });

      if (zuzuReply && zuzuReply !== 'PASS') {
        console.log(`Zuzu: ${zuzuReply}\n`);
        history.push({ speaker: 'Zuzu', text: zuzuReply });
      } else if (vexReply && vexReply !== 'PASS') {
        console.log('');
      }
    } finally {
      isThinking = false;
    }
  }

  console.log('\nCommands:');
  console.log('  - Type a message + Enter to talk (also sends current OBS frame)');
  console.log('  - Press Enter on a blank line to have them look at your screen right now');
  console.log('  - Type "/watch on" or "/watch off" to toggle 15s auto-screen checks');
  console.log('  - Type "exit" to save memory and quit\n');

  while (true) {
    const rawInput = await rl.question('Poly: ');
    const userInput = rawInput.trim();

    if (userInput.toLowerCase() === 'exit') {
      if (watchTimer) clearInterval(watchTimer);
      const summary = await summarizeSession(history);
      if (summary) {
        memory.sessions.push(summary);
        await saveMemory(memory);
        console.log('\nSaved session summary to memory.json.');
      }
      if (obsConnected) await obs.disconnect();
      rl.close();
      break;
    }

    if (userInput.toLowerCase() === '/watch on') {
      if (!watchTimer) {
        console.log('[Auto-Watch] Enabled (checking screen every 15s)...\n');
        watchTimer = setInterval(() => runTurn(null), 15000);
      }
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

    // Blank Enter = look at screen silently; text = speak + look at screen
    await runTurn(userInput || null);
  }
}

main().catch((err) => {
  console.error('Error:', err);
  process.exit(1);
});