import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { GoogleGenAI } from '@google/genai';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const MODEL = 'gemini-3.5-flash-lite';

const DATA_DIR = path.resolve('.');
const KNOWLEDGE_PATH = path.join(DATA_DIR, 'Jak Master Knowledge Base.md');
const VEX_PATH = path.join(DATA_DIR, 'agents', 'vex.md');
const ZUZU_PATH = path.join(DATA_DIR, 'agents', 'zuzu.md');
const MEMORY_PATH = path.join(DATA_DIR, 'memory.json');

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

async function askAgent({ personaText, knowledgeText, memory, history, agentName }) {
  const prompt = [
    `Shared Knowledge Base:\n${knowledgeText}`,
    `Long-Term Memory (past sessions):\n${JSON.stringify(memory.sessions.slice(-10), null, 2)}`,
    `Recent Conversation:\n${history.map((m) => `${m.speaker}: ${m.text}`).join('\n')}`,
    `Now write ${agentName}'s next reply.`
  ].join('\n\n---\n\n');

  const response = await ai.models.generateContent({
    model: MODEL,
    contents: prompt,
    config: {
      systemInstruction: personaText,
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

  const history = [];
  const rl = readline.createInterface({ input, output });

  console.log('Vex & Zuzu online. Type a message or "exit" to save memory and quit.\n');

  while (true) {
    const userInput = (await rl.question('Poly: ')).trim();
    if (!userInput) continue;

    if (userInput.toLowerCase() === 'exit') {
      const summary = await summarizeSession(history);
      if (summary) {
        memory.sessions.push(summary);
        await saveMemory(memory);
        console.log('\nSaved session summary to memory.json.');
      }
      rl.close();
      break;
    }

    history.push({ speaker: 'Poly', text: userInput });

    const vexReply = await askAgent({
      personaText: vexText,
      knowledgeText,
      memory,
      history,
      agentName: 'Vex'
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
      agentName: 'Zuzu'
    });

    if (zuzuReply && zuzuReply !== 'PASS') {
      console.log(`Zuzu: ${zuzuReply}\n`);
      history.push({ speaker: 'Zuzu', text: zuzuReply });
    } else {
      console.log('');
    }
  }
}

main().catch((err) => {
  console.error('Error:', err);
  process.exit(1);
});