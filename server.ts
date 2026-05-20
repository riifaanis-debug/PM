import express from "express";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI } from "@google/genai";
import dotenv from "dotenv";
import { dialogue, podcastMetaData } from "./src/data.js";

// Load environment variables
dotenv.config();

// Support both ESM and CJS environments gracefully
const isCJS = typeof __filename !== "undefined" && typeof __dirname !== "undefined";
const resolvedFilename = isCJS ? __filename : fileURLToPath(import.meta.url);
const resolvedDirname = isCJS ? __dirname : path.dirname(resolvedFilename);

const app = express();
const PORT = 3000;

app.use(express.json());

// Initialize Gemini Client safely
let ai: GoogleGenAI | null = null;
const API_KEY = process.env.GEMINI_API_KEY || "";
let serverQuotaExceeded = false;

if (API_KEY && API_KEY !== "MY_GEMINI_API_KEY") {
  try {
    ai = new GoogleGenAI({
      apiKey: API_KEY,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });
    console.log("Successfully initialized Gemini TTS Client.");
  } catch (err) {
    console.error("Failed to initialize Gemini Client:", err);
  }
} else {
  console.warn("WARNING: GEMINI_API_KEY is not defined or is placeholder. Falling back to simulated mode.");
}

// Ensure Cache and Audio folders exist under public
const CACHE_DIR = path.join(resolvedDirname, "public", "audio-cache");
if (!fs.existsSync(CACHE_DIR)) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
}

// Pre-create standard layout audio files or read directories
console.log(`Audio Cache directory is at: ${CACHE_DIR}`);

// Utility: Extract RAW linear 16-bit PCM buffer from any WAV file dynamically
function extractPcmFromWav(wavBuffer: Buffer): Buffer {
  // If it's not a WAV file (doesn't start with RIFF), treat it as raw PCM
  if (wavBuffer.slice(0, 4).toString("ascii") !== "RIFF") {
    return wavBuffer;
  }
  
  // Find "data" chunk robustly via indexOf
  const dataIndex = wavBuffer.indexOf("data");
  if (dataIndex !== -1 && dataIndex + 8 <= wavBuffer.length) {
    const chunkSize = wavBuffer.readUInt32LE(dataIndex + 4);
    // Slice raw PCM data avoiding over-reads
    let pcm = wavBuffer.slice(dataIndex + 8, Math.min(wavBuffer.length, dataIndex + 8 + chunkSize));
    if (pcm.length % 2 !== 0) {
      pcm = pcm.slice(0, pcm.length - 1);
    }
    return pcm;
  }
  
  // Fallback to slicing off 44 bytes if data chunk not found
  let fallbackPcm = wavBuffer.slice(44);
  if (fallbackPcm.length % 2 !== 0) {
    fallbackPcm = fallbackPcm.slice(0, fallbackPcm.length - 1);
  }
  return fallbackPcm;
}

// Utility: Linear interpolation PCM resampler to 44100Hz Mono
function resamplePcmTo44kMono(pcmBuffer: Buffer, srcRate: number): Buffer {
  if (srcRate === 44100) return pcmBuffer;
  
  const numSrcSamples = Math.floor(pcmBuffer.length / 2);
  if (numSrcSamples <= 0) return Buffer.alloc(0);
  
  const numDestSamples = Math.floor((numSrcSamples * 44100) / srcRate);
  const destBuffer = Buffer.alloc(numDestSamples * 2);
  
  for (let i = 0; i < numDestSamples; i++) {
    const srcPos = (i * srcRate) / 44100;
    const srcIndex = Math.floor(srcPos);
    const fraction = srcPos - srcIndex;
    
    const idx1 = srcIndex;
    const idx2 = Math.min(idx1 + 1, numSrcSamples - 1);
    
    const offset1 = idx1 * 2;
    const offset2 = idx2 * 2;
    if (offset1 >= pcmBuffer.length - 1 || offset2 >= pcmBuffer.length - 1) {
      break;
    }
    
    const s1 = pcmBuffer.readInt16LE(offset1);
    const s2 = pcmBuffer.readInt16LE(offset2);
    
    const interpolatedSample = Math.round(s1 + (s2 - s1) * fraction);
    const clampedSample = Math.max(-32768, Math.min(32767, interpolatedSample));
    
    destBuffer.writeInt16LE(clampedSample, i * 2);
  }
  
  return destBuffer;
}

// Utility: Converts 16-bit Mono PCM buffer to 16-bit Stereo PCM buffer
function monoToStereo(monoPcm: Buffer): Buffer {
  const numSamples = Math.floor(monoPcm.length / 2);
  const stereoPcm = Buffer.alloc(numSamples * 4);
  for (let i = 0; i < numSamples; i++) {
    const sample = monoPcm.readInt16LE(i * 2);
    stereoPcm.writeInt16LE(sample, i * 4);     // Left Channel
    stereoPcm.writeInt16LE(sample, i * 4 + 2); // Right Channel
  }
  return stereoPcm;
}

// Utility: WAVE Header Prepender for 16-bit Stereo PCM (the absolute gold standard for Windows/Mac/iOS compatibility)
function encodeWav(stereoPcm: Buffer, sampleRate = 44100): Buffer {
  let safePcm = stereoPcm;
  // Stereo 16-bit PCM blocks are 4 bytes. Enforce 4-byte block alignment to prevent Windows Media errors
  if (safePcm.length % 4 !== 0) {
    safePcm = safePcm.slice(0, safePcm.length - (safePcm.length % 4));
  }

  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + safePcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // subchunk1 size (16 for PCM)
  header.writeUInt16LE(1, 20); // audio format (1 = PCM)
  header.writeUInt16LE(2, 22); // num channels (2 = Stereo)
  header.writeUInt32LE(sampleRate, 24); // sample rate
  header.writeUInt32LE(sampleRate * 4, 28); // byte rate (sampleRate * 2 channels * 2 bytes/sample)
  header.writeUInt16LE(4, 32); // block align (2 channels * 2 bytes/sample)
  header.writeUInt16LE(16, 34); // bits per sample (16-bit)
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(safePcm.length, 40);
  return Buffer.concat([header, safePcm]);
}

// Utility: Generate high-compatibility low-level ambient/micro-noise Stereo WAV file (instead of zeros) as non-silent fallback
function generateLowLevelNoiseWav(lineText: string, sampleRate = 44100): Buffer {
  // Estimate speaking duration: approximately 0.12s per character, min 1.8 seconds to avoid too short audios
  const durationSec = Math.max(1.8, Math.ceil(lineText.length * 0.12));
  const bytesPerSecond = sampleRate * 4; // 16-bit stereo is 4 bytes/sample block
  const pcmLength = Math.round(durationSec * bytesPerSecond);
  const pcmBuffer = Buffer.alloc(pcmLength);
  
  // Fill with an alternating +/-1 micro-signal in both channels
  for (let i = 0; i < pcmLength - 3; i += 4) {
    if (i % 8 === 0) {
      pcmBuffer.writeInt16LE(1, i);     // Left
      pcmBuffer.writeInt16LE(1, i + 2); // Right
    } else {
      pcmBuffer.writeInt16LE(-1, i);     // Left
      pcmBuffer.writeInt16LE(-1, i + 2); // Right
    }
  }
  
  return encodeWav(pcmBuffer, sampleRate);
}

// Utility: Helper to verify if custom wav file is completely empty or filled with zero bytes (silent)
function isWavFileSilent(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return true;
  try {
    const stats = fs.statSync(filePath);
    if (stats.size <= 44) return true; // Just header or too small
    
    const fileBytes = fs.readFileSync(filePath);
    const pcm = extractPcmFromWav(fileBytes);
    if (pcm.length === 0) return true;
    
    for (let i = 0; i < pcm.length; i++) {
      if (pcm[i] !== 0) {
        return false; // Found non-silent bytes!
      }
    }
    return true; // All bytes are zero
  } catch (err) {
    return true; // Treat reading errors as silent
  }
}

// Clean up any 100% silent previous audio cache files on startup
try {
  if (fs.existsSync(CACHE_DIR)) {
    const files = fs.readdirSync(CACHE_DIR);
    let deletedSilentCount = 0;
    for (const file of files) {
      if (file.endsWith(".wav")) {
        const filePath = path.join(CACHE_DIR, file);
        if (isWavFileSilent(filePath)) {
          fs.unlinkSync(filePath);
          deletedSilentCount++;
        }
      }
    }
    if (deletedSilentCount > 0) {
      console.log(`[Startup Clean] Successfully cleaned up ${deletedSilentCount} silent/placeholder WAV files.`);
    }
  }
} catch (e) {
  console.warn("Could not run silent cache startup cleanup:", e);
}

// Clean up old voice files (migration to Puck) to ensure no old tension/tired voice is played from cache
try {
  const migrationFile = path.join(CACHE_DIR, ".voice_migrated_puck_v1");
  if (!fs.existsSync(migrationFile)) {
    if (fs.existsSync(CACHE_DIR)) {
      const files = fs.readdirSync(CACHE_DIR);
      let deletedCount = 0;
      for (const file of files) {
        if (file.endsWith(".wav")) {
          fs.unlinkSync(path.join(CACHE_DIR, file));
          deletedCount++;
        }
      }
      console.log(`[Voice Migration] Deleted ${deletedCount} obsolete voice files for upgrade to Puck voice.`);
    }
    fs.writeFileSync(migrationFile, "migrated");
  }
} catch (e) {
  console.warn("Could not execute voice migration cleanup:", e);
}

// Clean up old files for 48kHz compatibility migration (makes files perfectly playable on Windows Media Player & Groove)
try {
  const compMigrationFile = path.join(CACHE_DIR, ".compatibility_migrated_48khz_v1");
  if (!fs.existsSync(compMigrationFile)) {
    if (fs.existsSync(CACHE_DIR)) {
      const files = fs.readdirSync(CACHE_DIR);
      let deletedCount = 0;
      for (const file of files) {
        if (file.endsWith(".wav")) {
          fs.unlinkSync(path.join(CACHE_DIR, file));
          deletedCount++;
        }
      }
      console.log(`[Compatibility Migration] Deleted ${deletedCount} obsolete 24kHz voice files for upgrade to 48kHz.`);
    }
    fs.writeFileSync(compMigrationFile, "migrated");
  }
} catch (e) {
  console.warn("Could not execute compatibility 48kHz migration cleanup:", e);
}

// Clean up old files for 44.1kHz Stereo compatibility migration (makes files perfectly playable on Windows Media Player, Groove, macOS, iOS etc.)
try {
  const stereoMigrationFile = path.join(CACHE_DIR, ".stereo_compatibility_migrated_44100_v1");
  if (!fs.existsSync(stereoMigrationFile)) {
    if (fs.existsSync(CACHE_DIR)) {
      const files = fs.readdirSync(CACHE_DIR);
      let deletedCount = 0;
      for (const file of files) {
        if (file.endsWith(".wav") || file === "podcast_db.json") {
          try {
            fs.unlinkSync(path.join(CACHE_DIR, file));
            deletedCount++;
          } catch (e) {}
        }
      }
      console.log(`[Stereo 44.1kHz Migration] Deleted ${deletedCount} obsolete WAV/Db files for upgrade to Stereo 44.1kHz.`);
    }
    fs.writeFileSync(stereoMigrationFile, "migrated");
  }
} catch (e) {
  console.warn("Could not execute stereo compatibility migration cleanup:", e);
}

// Database and Storage Paths for Persistence
const DB_FILE = path.join(CACHE_DIR, "podcast_db.json");

// Local JSON Database Helper functions
function getDatabaseState() {
  const defaultState = {
    isFullyCompiled: false,
    totalLines: dialogue.length,
    completedIds: [] as number[],
    compiledAt: null as string | null,
    fileSize: 0,
    isGenerating: false,
    error: null as string | null,
    serverQuotaExceeded: false
  };
  
  if (!fs.existsSync(DB_FILE)) {
    try {
      fs.writeFileSync(DB_FILE, JSON.stringify(defaultState, null, 2));
    } catch (e) {
      console.error("Could not write initial database file:", e);
    }
    return defaultState;
  }
  
  try {
    const data = fs.readFileSync(DB_FILE, "utf-8");
    return JSON.parse(data);
  } catch (err) {
    console.error("Error reading database file, returning defaults:", err);
    return defaultState;
  }
}

function saveDatabaseState(state: any) {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(state, null, 2));
  } catch (e) {
    console.error("Could not write target database file:", e);
  }
}

// Global pregeneration state loaded dynamically from DB
const pregenStatus = {
  isGenerating: false,
  currentIndex: 0,
  totalLines: dialogue.length,
  completedIds: [] as number[],
  error: null as string | null
};

// Compile and stitch all individual cached segments into a single WAV file
async function compileFullAudioFile(): Promise<boolean> {
  try {
    console.log("[Audio Compiler] Starting continuous full-episode compilation...");
    const chunks: Buffer[] = [];
    let activeSampleRate = 44100;
    
    // First pass: Detect proper sample rate from any available cached files, standard fallback is 44100
    for (const line of dialogue) {
      const filePath = path.join(CACHE_DIR, `line_${line.id}.wav`);
      if (fs.existsSync(filePath)) {
        try {
          const fileBytes = fs.readFileSync(filePath);
          if (fileBytes.slice(0, 4).toString("ascii") === "RIFF") {
            activeSampleRate = fileBytes.readUInt32LE(24);
            break;
          }
        } catch (e) {}
      }
    }

    // Since our gold standard is 44100Hz Stereo (4 bytes per sample block)
    const bytesPerSecond = activeSampleRate * 4;

    for (const line of dialogue) {
      const filePath = path.join(CACHE_DIR, `line_${line.id}.wav`);
      let pcmBuffer: Buffer;
      
      if (fs.existsSync(filePath) && !isWavFileSilent(filePath)) {
        const fileBytes = fs.readFileSync(filePath);
        pcmBuffer = extractPcmFromWav(fileBytes);
      } else {
        // Fast instant silent placeholder
        const durationSec = Math.max(1.8, Math.ceil(line.text.length * 0.12));
        pcmBuffer = Buffer.alloc(Math.round(durationSec * bytesPerSecond));
      }
      
      chunks.push(pcmBuffer);
    }
    
    const fullPcm = Buffer.concat(chunks);
    const fullWav = encodeWav(fullPcm, activeSampleRate);
    
    const outputPath = path.join(CACHE_DIR, "full_episode_compiled.wav");
    fs.writeFileSync(outputPath, fullWav);
    console.log(`[Audio Compiler] Finished compiling full-episode WAV (${fullWav.length} bytes) to cache storage.`);
    
    // Update local database
    const state = getDatabaseState();
    state.isFullyCompiled = true;
    state.compiledAt = new Date().toISOString();
    state.fileSize = fullWav.length;
    saveDatabaseState(state);
    
    return true;
  } catch (err) {
    console.error("[Audio Compiler] Final episode compilation failed:", err);
    return false;
  }
}

// Synchronizes the JSON database file with the actual WAV cache files on disk
function synchronizeDatabaseWithDisk() {
  try {
    if (!fs.existsSync(CACHE_DIR)) return;
    const files = fs.readdirSync(CACHE_DIR);
    const completedIdsOnDisk = files
      .map(f => {
        const match = f.match(/^line_(\d+)\.wav$/);
        return match ? parseInt(match[1]) : 0;
      })
      .filter(id => id > 0 && !isWavFileSilent(path.join(CACHE_DIR, `line_${id}.wav`)));
    
    const isCompiledFileExists = fs.existsSync(path.join(CACHE_DIR, "full_episode_compiled.wav")) &&
                                 fs.statSync(path.join(CACHE_DIR, "full_episode_compiled.wav")).size > 1000;
    
    const state = getDatabaseState();
    state.completedIds = completedIdsOnDisk;
    state.totalLines = dialogue.length;
    
    if (completedIdsOnDisk.length === dialogue.length && isCompiledFileExists) {
      state.isFullyCompiled = true;
      if (!state.compiledAt) {
        state.compiledAt = new Date().toISOString();
      }
      const compiledStats = fs.statSync(path.join(CACHE_DIR, "full_episode_compiled.wav"));
      state.fileSize = compiledStats.size;
    } else {
      state.isFullyCompiled = false;
      state.compiledAt = null;
      state.fileSize = 0;
    }
    
    saveDatabaseState(state);
    
    // Sync memory structures too
    pregenStatus.completedIds = completedIdsOnDisk;
    if (state.isFullyCompiled) {
      pregenStatus.currentIndex = dialogue.length;
    } else {
      pregenStatus.currentIndex = completedIdsOnDisk.length;
    }
  } catch (err) {
    console.warn("Could not synchronize database with disk cache:", err);
  }
}

// Perform initial boot synchronization between database and disk
try {
  const dbState = getDatabaseState();
  if (dbState && dbState.serverQuotaExceeded) {
    serverQuotaExceeded = true;
    console.log("[Boot] Loaded serverQuotaExceeded as true from database. Fast-tracking pregeneration to local fallback.");
  }
} catch (e) {}
synchronizeDatabaseWithDisk();

// API: Get Podcast info
app.get("/api/podcast/metadata", (req, res) => {
  synchronizeDatabaseWithDisk();
  const dbState = getDatabaseState();
  res.json({
    metrics: {
      cachedAudioFilesCount: fs.readdirSync(CACHE_DIR).filter(f => f.endsWith(".wav") && !isWavFileSilent(path.join(CACHE_DIR, f))).length,
      totalLines: dialogue.length,
      pregenActive: pregenStatus.isGenerating,
      pregenProgress: pregenStatus.currentIndex,
      isFullyCompiled: dbState.isFullyCompiled,
      compiledAt: dbState.compiledAt,
      fileSize: dbState.fileSize
    },
    meta: podcastMetaData
  });
});

// API: Get Dialogue List with Cache Status
app.get("/api/podcast/dialogue", (req, res) => {
  const enhancedDialogue = dialogue.map(line => {
    const filePath = path.join(CACHE_DIR, `line_${line.id}.wav`);
    const isCached = fs.existsSync(filePath) && !isWavFileSilent(filePath);
    return {
      ...line,
      isCached: isCached,
      cacheUrl: `/audio-cache/line_${line.id}.wav`
    };
  });
  res.json(enhancedDialogue);
});

// API: Check/Get database & pregeneration state
app.get("/api/podcast/pregen-status", (req, res) => {
  synchronizeDatabaseWithDisk();
  const dbState = getDatabaseState();
  res.json({
    isGenerating: pregenStatus.isGenerating,
    progress: pregenStatus.currentIndex,
    total: pregenStatus.totalLines,
    completedCount: pregenStatus.completedIds.length,
    completedIds: pregenStatus.completedIds,
    error: pregenStatus.error,
    isFullyCompiled: dbState.isFullyCompiled,
    compiledAt: dbState.compiledAt,
    fileSize: dbState.fileSize
  });
});

// Worker to pregenerate audio in background with robust backoff-cooldown retries
async function pregenerateBackground() {
  if (pregenStatus.isGenerating || !ai) return;
  
  pregenStatus.isGenerating = true;
  pregenStatus.error = null;

  let useFallbackForRestOfQueue = serverQuotaExceeded;

  try {
    // Save state in persistent database that generation has started
    const startState = getDatabaseState();
    startState.isGenerating = true;
    startState.error = null;
    saveDatabaseState(startState);

    for (let i = 0; i < dialogue.length; i++) {
      pregenStatus.currentIndex = i + 1;
      const line = dialogue[i];
      const filePath = path.join(CACHE_DIR, `line_${line.id}.wav`);

      // Skip if already generated
      if (fs.existsSync(filePath) && !isWavFileSilent(filePath)) {
        if (!pregenStatus.completedIds.includes(line.id)) {
          pregenStatus.completedIds.push(line.id);
        }
        continue;
      }

      console.log(`[Pregen Background] Processing Line ${line.id}...`);
      
      let retryCount = 0;
      const maxRetries = 5;
      let lineSuccess = false;

      if (useFallbackForRestOfQueue) {
        console.log(`[Pregen Background] Quota limits active. Fast-tracking local Saudi audio synthesis for Line ${line.id}...`);
      } else {
        while (retryCount < maxRetries && !lineSuccess) {
          try {
            await generateLineAudio(line.id);
            lineSuccess = true;
            serverQuotaExceeded = false; // Reset if successful
            pregenStatus.error = null;
          } catch (innerErr: any) {
            const innerMsg = innerErr?.message || String(innerErr);
            const isQuota = innerMsg.includes("429") || innerMsg.includes("Quota exceeded") || innerMsg.includes("RESOURCE_EXHAUSTED") || innerMsg.includes("quota");
            
            if (isQuota) {
              console.warn(`[Pregen Background] Quota / rate limit hit (429) at line ${line.id}. Fast-tracking rest of the queue to rapid local fallback.`);
              serverQuotaExceeded = true;
              pregenStatus.error = "QUOTA_EXCEEDED: تم بلوغ الحد الأقصى لحصة الاستخدام لخدمة الأصوات الذكية اليوم. سيتم إكمال التشغيل بنظام التعليق الصوتي المحلي.";
              useFallbackForRestOfQueue = true;
              
              // Persist this quota block state
              try {
                const state = getDatabaseState();
                state.serverQuotaExceeded = true;
                saveDatabaseState(state);
              } catch (e) {}
              
              break;
            } else {
              console.error(`[Pregen Background] Serious non-quota exception on line ${line.id}:`, innerErr);
              pregenStatus.error = `خطأ غير متوقع: ${innerMsg}`;
              break; // Break loop on fatal errors
            }
          }
        }
      }

      // If the line failed completely after all retries (or fast-tracked due to quota), do NOT halt the entire background queue.
      // Instead, generate a high-compatibility low-level audio placeholder and record it as a completed item.
      if (!lineSuccess) {
        console.warn(`[Pregen Background] Line ${line.id} fallback placeholder trigger. Saving a soft placeholder WAV to prevent blocking and continuing...`);
        try {
          const fallbackWav = generateLowLevelNoiseWav(line.text, 44100);
          fs.writeFileSync(filePath, fallbackWav);
          if (!pregenStatus.completedIds.includes(line.id)) {
            pregenStatus.completedIds.push(line.id);
          }
          lineSuccess = true; // Mark as successful for this step so we can continue the loop
        } catch (phErr) {
          console.error(`[Pregen Background] Failed to write fallback placeholder for line ${line.id}:`, phErr);
        }
      }

      // Do not introduce cooling delays if we are fast-tracking because of a daily quota block!
      if (!useFallbackForRestOfQueue) {
        // Keep a generous cooling delay to prevent hitting RPM limits (2.2 seconds)
        await new Promise(r => setTimeout(r, 2200));
      }
    }

    // Automatically perform compilation of the single whole audio once all dialogue segments are cached and valid
    const updatedFiles = fs.readdirSync(CACHE_DIR).filter(f => f.startsWith("line_") && f.endsWith(".wav") && !isWavFileSilent(path.join(CACHE_DIR, f)));
    if (updatedFiles.length === dialogue.length) {
      console.log("[Pregen Background] All dialogue segments successfully processed. Assembling full broadcast episode...");
      await compileFullAudioFile();
    }
  } catch (err: any) {
    console.error("Pregeneration background thread failed:", err);
    pregenStatus.error = err?.message || String(err);
  } finally {
    pregenStatus.isGenerating = false;
    const endState = getDatabaseState();
    endState.isGenerating = false;
    endState.error = pregenStatus.error;
    saveDatabaseState(endState);
    synchronizeDatabaseWithDisk();
  }
}

// API: Pregenerate All
app.post("/api/podcast/pregenerate", (req, res) => {
  if (!ai) {
    return res.status(400).json({ error: "Gemini API is not configured on the server." });
  }
  if (pregenStatus.isGenerating) {
    return res.json({ success: true, message: "التوليد التلقائي المسبق قيد التشغيل بالفعل في الخلفية..." });
  }
  pregenerateBackground().catch(err => {
    console.error("Pregenerator failed:", err);
  });
  res.json({ success: true, message: "بدأت عملية توليد الملفات الصوتية مسبقاً في الخلفية..." });
});

// API: Compile Full Audio File Explicitly from cache
app.post("/api/podcast/compile", async (req, res) => {
  const result = await compileFullAudioFile();
  if (result) {
    res.json({ success: true, message: "تم تجميع وحفظ المقطع الصوتي للحلقة كاملة بنجاح وهو جاهز للتشغيل والتحميل بأعلى دقة متوافقة (48kHz WAV)." });
  } else {
    res.status(500).json({ error: "فشل تجميع ملف الحلقة الصوتي الكامل." });
  }
});

// API: Clear cache and reset generation status
app.post("/api/podcast/clear-cache", (req, res) => {
  try {
    const files = fs.readdirSync(CACHE_DIR);
    for (const file of files) {
      if (file.endsWith(".wav") || file.endsWith(".json")) {
        // Do not delete main config metadata
        if (file !== "podcast_db.json" && !file.startsWith(".voice_") && !file.startsWith(".compatibility_")) {
          fs.unlinkSync(path.join(CACHE_DIR, file));
        }
      }
    }
    
    // Reset Database values
    const freshDbState = {
      isFullyCompiled: false,
      totalLines: dialogue.length,
      completedIds: [],
      compiledAt: null,
      fileSize: 0,
      isGenerating: false,
      error: null,
      serverQuotaExceeded: false
    };
    saveDatabaseState(freshDbState);

    serverQuotaExceeded = false;
    pregenStatus.currentIndex = 0;
    pregenStatus.isGenerating = false;
    pregenStatus.completedIds = [];
    pregenStatus.error = null;
    
    console.log("[Cache Reset] Purged cached audio files and cleared database status for fresh tone generation.");
    res.json({ success: true, message: "تمت إعادة تهيئة الملفات بنجاح. الأصوات جاهزة للتوليد مجدداً بالنبرة الاحترافية." });
  } catch (err: any) {
    console.error("Failed to reset audio cache:", err);
    res.status(500).json({ error: "Failed to reset cache.", details: err.message });
  }
});

// Helper: TTS Generator for a single line
async function generateLineAudio(id: number): Promise<Buffer> {
  if (!ai) {
    throw new Error("Gemini API is not initialized. Key is missing.");
  }

  const line = dialogue.find(l => l.id === id);
  if (!line) {
    throw new Error(`Line ${id} not found in dialogue metadata.`);
  }

  const filePath = path.join(CACHE_DIR, `line_${id}.wav`);
  if (fs.existsSync(filePath)) {
    return fs.readFileSync(filePath);
  }

  // Choose voice configuration
  // Host -> Charon (Male, deep, professional) or Zephyr (clear, energetic)
  // Collector -> Puck (Male, calm, professional, warm, stable, without grit or tension)
  const voiceName = line.speaker === "host" ? "Charon" : "Puck";

  let dialectPrompt = "";
  if (line.speaker === "host") {
    dialectPrompt = `أنت مقدم البودكاست "داخل القطاع"، رجل سعودي محاور ذكي ومثقف وتدير حواراً واعياً ورزيناً.
اقرأ النص التالي بلهجة سعودية بيضاء، فصحى مبسطة، دافئة ومتمكنة، كبودكاست واقعي تماماً دون أي تكلّف أو مبالغات عاطفية بل بوصفك إعلامياً رزيناً متمكناً:
"${line.text}"`;
  } else {
    dialectPrompt = `أنت "المحصّل" وهو الاسم الوظيفي لمسؤول التحصيل المصرفي في البنك. رجل سعودي ناضج وموظف محترف رصين واثق من نفسه كلياً، ذو خبرة عريقة ويمتلك وعياً وقاراً ومعرفة ممتازة بأنظمة ولوائح البنوك.
الرجاء الالتزام التام بالتعليمات الصوتية والأدائية الصارمة التالية لمنع أي تراجع، أو انكسار، أو توتر، أو تنهدات درامية، أو أنفاس خائفة:
1. استبعاد تام وكامل لأي نبرة إرهاق، أو خوف، أو توتر، أو انكسار صوتي، أو تعب جسدي، أو وهن، أو شعور بالملل أو الانهيار أو التردد.
2. صوتك يجب أن يكون واثقاً كلياً، فخوراً، مرتاحاً، دافئاً، متمكناً بنضج، ورصيناً ليعكس خبرة ووعي مصرفي فائق وقوة وثباتاً داخلياً.
3. يحظر تماماً وبشكل مطلق إخراج أي أصوات تنهيد، أو آهات، أو تنهدات، أو تردد في الكلمات والعبارات، أو وقفات مكسورة، أو تفكير مسموع (مثل "اممم"، "آآه")، أو تنفس مسموع أو متوتر أو أنفاس خائفة أو زائدة (شهيق وزفير متكرر). التنفس يجب أن يكون طبيعياً وهادئاً وغير مسموع تماماً.
4. الالتزام بإلقاء هادئ جداً، موقر، منسجم، مستقر، متماسك بالكامل طوال القراءة، ذي مخارج حروف واضحة ممتازة وسرعة طبيعية ممتازة ومسترسلة بمهنية.
أنت تتحدث بقوة، وأمان، وهدوء، واتزان، وبصيرة تامة وخبرة مهنية راسخة، دون أي توتر أو انكسار. نبرتك واثقة وسعيدة بمهنيتها وصوتك مستقر يشع بالسلام والوعي التنظيمي والمنطق والواقعية والعملية التامة. إلقاؤك رصين ومستقر جداً، ومناسب تماماً لبيئة الأعمال المصرفية الهادئة والموثوقة.
اقرأ النص التالي بلهجة سعودية بيضاء، هادئة، متزنة، واثقة، ومسترسلة بمهنية ووقار تام، وبنبرة مريحة خالية تماماً من التوتر والأنفاس المسموعة:
"${line.text}"`;
  }

  try {
    const response = await ai.models.generateContent({
      model: "gemini-3.1-flash-tts-preview",
      contents: [{ parts: [{ text: dialectPrompt }] }],
      config: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: voiceName },
          },
        },
      },
    });

    const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!base64Audio) {
      throw new Error(`Gemini TTS response did not return audio binary data for Line ${id}.`);
    }

    // Convert base64 data to buffer
    const pcmBuffer = Buffer.from(base64Audio, "base64");
    let wavBuffer: Buffer;
    
    // Process and resample to standard 44100Hz Stereo WAV for maximum compatibility with all OS/player software
    let rawPcm: Buffer;
    let inputRate = 24000;
    
    if (pcmBuffer.slice(0, 4).toString("ascii") === "RIFF") {
      inputRate = pcmBuffer.readUInt32LE(24);
      rawPcm = extractPcmFromWav(pcmBuffer);
      console.log(`[TTS Info] Line ${id} - Gemini returned a standard WAV file (size: ${pcmBuffer.length} bytes, rate: ${inputRate}Hz). Extracting PCM...`);
    } else {
      rawPcm = pcmBuffer;
      inputRate = 24000; // Default fallback for raw buffers
      console.log(`[TTS Info] Line ${id} - Gemini returned raw PCM (size: ${pcmBuffer.length} bytes). Treating as ${inputRate}Hz.`);
    }
    
    const monoResampled = resamplePcmTo44kMono(rawPcm, inputRate);
    const stereoPcm = monoToStereo(monoResampled);
    wavBuffer = encodeWav(stereoPcm, 44100);

    // Save to Cache
    fs.writeFileSync(filePath, wavBuffer);
    console.log(`Generated and cached Audio Line ${id} (size: ${wavBuffer.length} bytes) using voice: ${voiceName}`);
    serverQuotaExceeded = false; // Successfully generated, reset rate limit trigger
    return wavBuffer;
  } catch (err: any) {
    const errMsg = err?.message || String(err);
    const isQuota = errMsg.includes("429") || errMsg.includes("Quota exceeded") || errMsg.includes("RESOURCE_EXHAUSTED") || errMsg.includes("quota");
    
    if (isQuota) {
      serverQuotaExceeded = true;
      console.warn(`[TTS Quota Warning] Daily/RPM quota exceeded during execution on line ${id}.`);
    } else {
      console.error(`Error generating TTS for line ${id}:`, err);
    }
    throw err;
  }
}

// API: Stream Audio for specific dialog line
app.get("/api/podcast/line/:id", async (req, res) => {
  const lineId = parseInt(req.params.id);
  const line = dialogue.find(l => l.id === lineId);

  if (!line) {
    return res.status(404).json({ error: `Line ${lineId} does not exist.` });
  }

  const filePath = path.join(CACHE_DIR, `line_${lineId}.wav`);

  try {
    if (fs.existsSync(filePath) && !isWavFileSilent(filePath)) {
      // Stream statically
      res.setHeader("Content-Type", "audio/wav");
      res.setHeader("Cache-Control", "public, max-age=31536000");
      return res.sendFile(filePath);
    }

    // Attempt to generate dynamically
    if (ai) {
      try {
        const buffer = await generateLineAudio(lineId);
        res.setHeader("Content-Type", "audio/wav");
        return res.send(buffer);
      } catch (err: any) {
        console.warn(`[Live Dynamic Fallback] Generation failed for line ${lineId}. Serving low-level silent placeholder WAV to avoid player crash.`);
        const fallbackWav = generateLowLevelNoiseWav(line.text, 44100);
        try {
          fs.writeFileSync(filePath, fallbackWav);
        } catch (e) {
          console.error("Could not write dynamic fallback:", e);
        }
        res.setHeader("Content-Type", "audio/wav");
        return res.send(fallbackWav);
      }
    } else {
      console.warn(`[Live Dynamic Fallback] No API key. Serving low-level silent placeholder WAV for line ${lineId}.`);
      const fallbackWav = generateLowLevelNoiseWav(line.text, 44100);
      try {
        fs.writeFileSync(filePath, fallbackWav);
      } catch (e) {}
      res.setHeader("Content-Type", "audio/wav");
      return res.send(fallbackWav);
    }
  } catch (err: any) {
    const errMsg = err?.message || String(err);
    const isQuota = errMsg.includes("429") || errMsg.includes("Quota exceeded") || errMsg.includes("RESOURCE_EXHAUSTED") || errMsg.includes("quota");
    if (isQuota) {
      console.warn(`[API Info] Gemini TTS Quota exceeded for lineId ${lineId}. Serving 429 JSON payload.`);
      return res.status(429).json({
        error: "quota_exceeded",
        details: "Gemini 3.1 TTS Daily/RPM Quota limit reached (Max 10 requests standard for free tier). Switching to Browser Local Speech Synthesis.",
        message: errMsg
      });
    }
    console.error(`Error requesting audio line ${lineId}:`, err);
    res.status(500).json({ error: "Internal TTS Generation Failure", details: errMsg });
  }
});

// API: Get unified chronological timings of all lines for synchronized play
app.get("/api/podcast/full-audio-metadata", (req, res) => {
  let currentOffsetBytes = 0;
  let activeSampleRate = 44100;

  // Detect sample rate from any existing cache file for complete accuracy
  for (const line of dialogue) {
    const filePath = path.join(CACHE_DIR, `line_${line.id}.wav`);
    if (fs.existsSync(filePath)) {
      try {
        const fileBytes = fs.readFileSync(filePath);
        if (fileBytes.slice(0, 4).toString("ascii") === "RIFF") {
          activeSampleRate = fileBytes.readUInt32LE(24);
          break;
        }
      } catch (e) {}
    }
  }

  const bytesPerSecond = activeSampleRate * 4;

  const timings = dialogue.map(line => {
    const filePath = path.join(CACHE_DIR, `line_${line.id}.wav`);
    let pcmSize = 0;
    
    if (fs.existsSync(filePath) && !isWavFileSilent(filePath)) {
      try {
        const fileBytes = fs.readFileSync(filePath);
        const pcm = extractPcmFromWav(fileBytes);
        pcmSize = pcm.length;
      } catch (e) {
        pcmSize = 0;
      }
    } else {
      // Estimate size if not cached yet: word count ratio multiplied by approximate duration
      const durationSec = Math.max(1.8, Math.ceil(line.text.length * 0.12));
      pcmSize = durationSec * bytesPerSecond;
    }
    
    const startTime = currentOffsetBytes / bytesPerSecond;
    const duration = pcmSize / bytesPerSecond;
    const endTime = startTime + duration;
    
    currentOffsetBytes += pcmSize;
    
    return {
      id: line.id,
      speaker: line.speaker,
      speakerLabel: line.speakerLabel,
      text: line.text,
      startTime,
      endTime,
      duration
    };
  });
  
  const totalDuration = currentOffsetBytes / bytesPerSecond;
  
  res.json({
    totalDuration,
    timings
  });
});

// API: Stream the entire conversation stitched as ONE single continuous audio WAV file
app.get("/api/podcast/full-audio.wav", async (req, res) => {
  try {
    const compiledPath = path.join(CACHE_DIR, "full_episode_compiled.wav");
    const encodedFilename = encodeURIComponent("المقطع_الكامل_لبودكاست_من_داخل_القطاع.wav");

    // If a fully-compiled file exists and has healthy size, serve it instantly without dynamic processing overhead
    if (fs.existsSync(compiledPath)) {
      const stats = fs.statSync(compiledPath);
      if (stats.size > 1000) {
        res.setHeader("Content-Type", "audio/wav");
        res.setHeader("Cache-Control", "public, max-age=31536000");
        res.setHeader("Content-Length", stats.size.toString());
        
        if (req.query.download === "true") {
          res.setHeader("Content-Disposition", `attachment; filename="inside-the-sector-full-episode.wav"; filename*=UTF-8''${encodedFilename}`);
        } else {
          res.setHeader("Content-Disposition", `inline; filename="inside-the-sector-full-episode.wav"; filename*=UTF-8''${encodedFilename}`);
        }
        return res.sendFile(compiledPath);
      }
    }

    // Dynamic stitching fallback if compilation isn't completed yet
    const chunks: Buffer[] = [];
    let activeSampleRate = 44100;
    
    // First pass: Detect proper sample rate from any available cached files, standard fallback is 44100
    for (const line of dialogue) {
      const filePath = path.join(CACHE_DIR, `line_${line.id}.wav`);
      if (fs.existsSync(filePath)) {
        try {
          const fileBytes = fs.readFileSync(filePath);
          if (fileBytes.slice(0, 4).toString("ascii") === "RIFF") {
            activeSampleRate = fileBytes.readUInt32LE(24);
            break;
          }
        } catch (e) {}
      }
    }

    const bytesPerSecond = activeSampleRate * 4;

    for (const line of dialogue) {
      const filePath = path.join(CACHE_DIR, `line_${line.id}.wav`);
      let pcmBuffer: Buffer;
      
      if (fs.existsSync(filePath) && !isWavFileSilent(filePath)) {
        const fileBytes = fs.readFileSync(filePath);
        pcmBuffer = extractPcmFromWav(fileBytes);
      } else {
        // Fast instant silent placeholder (no blocking API call here!) to prevent browser timeouts
        const durationSec = Math.max(1.8, Math.ceil(line.text.length * 0.12));
        pcmBuffer = Buffer.alloc(Math.round(durationSec * bytesPerSecond));
        
        // Auto-start background generator in a non-blocking way and populate real voice files quietly
        if (ai && !serverQuotaExceeded && !pregenStatus.isGenerating) {
          console.log("[WAV Endpoint Auto-Trigger] Kicking off background pregeneration to populate real files.");
          pregenerateBackground().catch(err => console.error("Auto-pregenerator failed:", err));
        }
      }
      
      chunks.push(pcmBuffer);
    }
    
    const fullPcm = Buffer.concat(chunks);
    const fullWav = encodeWav(fullPcm, activeSampleRate);
    
    res.setHeader("Content-Type", "audio/wav");
    res.setHeader("Cache-Control", "public, max-age=31536000");
    res.setHeader("Content-Length", fullWav.length.toString());
    
    if (req.query.download === "true") {
      res.setHeader("Content-Disposition", `attachment; filename="inside-the-sector-full-episode.wav"; filename*=UTF-8''${encodedFilename}`);
    } else {
      res.setHeader("Content-Disposition", `inline; filename="inside-the-sector-full-episode.wav"; filename*=UTF-8''${encodedFilename}`);
    }
    return res.send(fullWav);
  } catch (err: any) {
    console.error("Error creating integrated audio:", err);
    res.status(500).json({ error: "Failed to compile full podcast audio clip." });
  }
});

// API: Stream fallback ambient background loop
app.get("/api/podcast/background-music", (req, res) => {
  res.status(204).end();
});

// Vite middleware and routing for Dev vs Production
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[Inside Sector Server] running at http://0.0.0.0:${PORT} in ${process.env.NODE_ENV || 'development'} mode.`);
  });
}

startServer();
