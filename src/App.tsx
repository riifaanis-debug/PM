import { useState, useEffect, useRef } from "react";
import { 
  Play, 
  Pause, 
  SkipForward, 
  SkipBack, 
  Volume2, 
  VolumeX, 
  Sliders, 
  Activity, 
  HelpCircle, 
  Sparkles, 
  FileText, 
  Map, 
  Layout, 
  Users, 
  CheckCircle, 
  AlertCircle, 
  RefreshCw, 
  Cpu, 
  ArrowLeftRight, 
  TrendingDown, 
  BookOpen,
  CloudLightning,
  User,
  Check,
  Music,
  Download,
  RotateCcw,
  Database,
  AlertTriangle
} from "lucide-react";
import { dialogue, podcastMetaData, DialogueLine } from "./data";

export default function App() {
  // State for Player
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playbackIndex, setPlaybackIndex] = useState<number>(0);
  const [audioState, setAudioState] = useState<'idle' | 'loading' | 'playing' | 'paused' | 'error'>('idle');
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1.0);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [volume, setVolume] = useState<number>(0.8);
  const [cacheStates, setCacheStates] = useState<Record<number, boolean>>({});
  
  // Timing state for single audio stream
  const [lineTimings, setLineTimings] = useState<any[]>([]);
  const [currentTimeSec, setCurrentTimeSec] = useState<number>(0);
  const [totalDurationSec, setTotalDurationSec] = useState<number>(0);

  // Background Pregenerator State
  const [sysMetadata, setSysMetadata] = useState<any>(null);
  const [pregenInfo, setPregenInfo] = useState({
    isGenerating: false,
    progress: 0,
    total: dialogue.length,
    completedCount: 0,
    error: null as string | null,
    isFullyCompiled: false,
    compiledAt: null as string | null,
    fileSize: 0
  });

  const [playbackMode, setPlaybackMode] = useState<'continuous' | 'segmented'>('segmented');
  const playbackModeRef = useRef<'continuous' | 'segmented'>('segmented');

  useEffect(() => {
    playbackModeRef.current = playbackMode;
  }, [playbackMode]);

  // Refs for tracking
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const transcriptRefs = useRef<Record<number, HTMLDivElement | null>>({});

  const playbackIndexRef = useRef<number>(0);
  const lineTimingsRef = useRef<any[]>([]);

  useEffect(() => {
    playbackIndexRef.current = playbackIndex;
  }, [playbackIndex]);

  useEffect(() => {
    lineTimingsRef.current = lineTimings;
  }, [lineTimings]);

  // Fallback / simulated timings
  const initializeEstimatedTimings = () => {
    let current = 0;
    const est = dialogue.map(line => {
      const duration = Math.max(1.8, Math.ceil(line.text.length * 0.12));
      const start = current;
      current += duration;
      return {
        id: line.id,
        speaker: line.speaker,
        speakerLabel: line.speakerLabel,
        text: line.text,
        startTime: start,
        endTime: current,
        duration
      };
    });
    setLineTimings(est);
    setTotalDurationSec(current);
  };

  // 1. Fetch backend Metadata and dialogue statuses on start
  const fetchBackendData = async () => {
    try {
      const metaRes = await fetch("/api/podcast/metadata");
      if (metaRes.ok) {
        const metaData = await metaRes.json();
        setSysMetadata(metaData);
      }

      const diagRes = await fetch("/api/podcast/dialogue");
      if (diagRes.ok) {
        const dialogData = await diagRes.json();
        const map: Record<number, boolean> = {};
        dialogData.forEach((line: any) => {
          map[line.id] = line.isCached;
        });
        setCacheStates(map);
      }

      // Fetch dynamic unified timings
      const timingsRes = await fetch("/api/podcast/full-audio-metadata");
      if (timingsRes.ok) {
        const timingsData = await timingsRes.json();
        setLineTimings(timingsData.timings);
        setTotalDurationSec(timingsData.totalDuration);
      } else {
        initializeEstimatedTimings();
      }
    } catch (err) {
      console.warn("Failed to contact custom server APIs, using client simulation mode.");
      initializeEstimatedTimings();
    }
  };

  useEffect(() => {
    fetchBackendData();
    
    // Setup audio element reference
    const audio = new Audio();
    audio.preload = "auto";
    audioRef.current = audio;

    const handleTimeUpdate = () => {
      if (playbackModeRef.current === 'continuous') {
        setCurrentTimeSec(audio.currentTime);
        const timings = lineTimingsRef.current;
        if (timings && timings.length > 0) {
          const index = timings.findIndex(t => audio.currentTime >= t.startTime && audio.currentTime < t.endTime);
          if (index !== -1 && index !== playbackIndexRef.current) {
            setPlaybackIndex(index);
          }
        }
      } else {
        const timings = lineTimingsRef.current;
        const currentIdx = playbackIndexRef.current;
        const timing = timings[currentIdx];
        if (timing) {
          setCurrentTimeSec(timing.startTime + audio.currentTime);
        }
      }
    };

    const handleAudioEnded = () => {
      if (playbackModeRef.current === 'continuous') {
        setIsPlaying(false);
        setAudioState('idle');
        setPlaybackIndex(0);
      } else {
        // Advance to next line automatically when the current line audio ends
        setPlaybackIndex(prev => {
          if (prev < dialogue.length - 1) {
            return prev + 1;
          } else {
            setIsPlaying(false);
            setAudioState('idle');
            return prev;
          }
        });
      }
    };

    const handleAudioPlaying = () => {
      setAudioState('playing');
    };

    const handleAudioPause = () => {
      if (audio.currentTime === audio.duration) {
        setAudioState('idle');
      } else {
        setAudioState('paused');
      }
    };

    const handleAudioError = (e: any) => {
      console.warn("Audio stream error occurred:", e);
      setAudioState('error');
    };

    audio.addEventListener('timeupdate', handleTimeUpdate);
    audio.addEventListener('ended', handleAudioEnded);
    audio.addEventListener('playing', handleAudioPlaying);
    audio.addEventListener('pause', handleAudioPause);
    audio.addEventListener('error', handleAudioError);
    
    return () => {
      audio.pause();
      audio.removeEventListener('timeupdate', handleTimeUpdate);
      audio.removeEventListener('ended', handleAudioEnded);
      audio.removeEventListener('playing', handleAudioPlaying);
      audio.removeEventListener('pause', handleAudioPause);
      audio.removeEventListener('error', handleAudioError);
    };
  }, []);

  // Poll pregeneration progress to maintain voice cache state in real-time
  useEffect(() => {
    const checkPregenStatus = async () => {
      try {
        const res = await fetch("/api/podcast/pregen-status");
        if (res.ok) {
          const data = await res.json();
          setPregenInfo(data);
          
          // Auto update cache list when item is completed
          if (data.completedIds) {
            setCacheStates(prev => {
              const updatedCache = { ...prev };
              let hasNewCache = false;
              data.completedIds.forEach((id: number) => {
                if (!updatedCache[id]) {
                  updatedCache[id] = true;
                  hasNewCache = true;
                }
              });
              return hasNewCache ? updatedCache : prev;
            });
          }
        }
      } catch (err) {
        // Safe fail-silent
      }
    };

    // Initial check and periodic polling
    checkPregenStatus();
    const interval = setInterval(checkPregenStatus, 2500);
    return () => clearInterval(interval);
  }, []);

  // Synchronize Audio playback state whenever play/pause or index changes
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    if (!isPlaying) {
      audio.pause();
      if (audioState !== 'idle') {
        setAudioState('paused');
      }
      return;
    }

    const currentLine = dialogue[playbackIndex];
    if (!currentLine) {
      setIsPlaying(false);
      setAudioState('idle');
      return;
    }

    if (playbackMode === 'segmented') {
      const srcUrl = `/api/podcast/line/${currentLine.id}`;
      const isCurrentLoaded = audio.src.includes(`/api/podcast/line/${currentLine.id}`);

      if (!isCurrentLoaded) {
        setAudioState('loading');
        audio.src = srcUrl;
        audio.playbackRate = playbackSpeed;
        audio.muted = isMuted;
        audio.volume = volume;
      }
      
      audio.play()
        .then(() => {
          setAudioState('playing');
        })
        .catch((err) => {
          console.warn("Failed to play segmented line audio:", err);
          setTimeout(() => {
            if (isPlaying && audioRef.current && audioRef.current.src.includes(srcUrl)) {
              audioRef.current.play().catch(() => {});
            }
          }, 100);
        });
    } else {
      const srcUrl = "/api/podcast/full-audio.wav";
      const isLoaded = audio.src.includes("full-audio.wav");

      if (!isLoaded) {
        setAudioState('loading');
        audio.src = srcUrl;
        audio.playbackRate = playbackSpeed;
        audio.muted = isMuted;
        audio.volume = volume;
      }

      // Sync position if it's outside the starting boundary of the line
      const timing = lineTimings[playbackIndex];
      if (timing) {
        const isCurrentLineBound = audio.currentTime >= timing.startTime && audio.currentTime < timing.endTime;
        const delta = Math.abs(audio.currentTime - timing.startTime);
        
        // If not within the line bounds, and we either just loaded or are substantially out-of-sync (> 1.2s), we seek
        if (!isCurrentLineBound && (!isLoaded || delta > 1.2)) {
          try {
            audio.currentTime = timing.startTime;
          } catch (e) {
            console.warn("Could not seek in continuous audio yet:", e);
          }
        }
      }

      audio.play()
        .then(() => {
          setAudioState('playing');
        })
        .catch((err) => {
          console.warn("Failed to play continuous audio:", err);
          setAudioState('error');
        });
    }
  }, [playbackIndex, isPlaying, playbackSpeed, lineTimings, playbackMode]);

  // Prefetch next 2 lines to populate cache proactively
  useEffect(() => {
    const prefetch = async (id: number) => {
      if (cacheStates[id]) return;
      try {
        await fetch(`/api/podcast/line/${id}`);
      } catch (e) {
        // Safe fail silent
      }
    };

    const nextLine1 = dialogue[playbackIndex + 1];
    const nextLine2 = dialogue[playbackIndex + 2];
    if (nextLine1) prefetch(nextLine1.id);
    if (nextLine2) prefetch(nextLine2.id);
  }, [playbackIndex]);

  // Scroll active list item to view
  useEffect(() => {
    const currentLine = dialogue[playbackIndex];
    if (!currentLine) return;

    const activeEl = transcriptRefs.current[currentLine.id];
    if (activeEl) {
      activeEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [playbackIndex]);

  // Update speed of existing audio element
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackSpeed;
    }
  }, [playbackSpeed]);

  // Update volume and mute state
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = volume;
      audioRef.current.muted = isMuted;
    }
  }, [volume, isMuted]);

  const handleNextLine = () => {
    if (playbackIndex < dialogue.length - 1) {
      const nextIdx = playbackIndex + 1;
      setPlaybackIndex(nextIdx);
      if (playbackMode === 'segmented' && audioRef.current && isPlaying) {
        audioRef.current.src = `/api/podcast/line/${dialogue[nextIdx].id}`;
        audioRef.current.currentTime = 0;
        audioRef.current.play().catch(() => {});
      }
    }
  };

  const handlePrevLine = () => {
    if (playbackIndex > 0) {
      const prevIdx = playbackIndex - 1;
      setPlaybackIndex(prevIdx);
      if (playbackMode === 'segmented' && audioRef.current && isPlaying) {
        audioRef.current.src = `/api/podcast/line/${dialogue[prevIdx].id}`;
        audioRef.current.currentTime = 0;
        audioRef.current.play().catch(() => {});
      }
    }
  };

  const togglePlay = () => {
    if (!audioRef.current) return;
    setIsPlaying(prev => {
      const nextPlaying = !prev;
      if (audioRef.current) {
        if (nextPlaying) {
          audioRef.current.play()
            .then(() => setAudioState('playing'))
            .catch(err => console.warn("Failed user-gesture play:", err));
        } else {
          audioRef.current.pause();
          setAudioState('paused');
        }
      }
      return nextPlaying;
    });
  };

  const triggerLineDirect = (index: number) => {
    setPlaybackIndex(index);
    setIsPlaying(true);
    
    if (audioRef.current) {
      const timing = lineTimings[index];
      if (playbackMode === 'segmented') {
        const line = dialogue[index];
        if (line) {
          audioRef.current.src = `/api/podcast/line/${line.id}`;
          audioRef.current.currentTime = 0;
        }
      } else {
        if (!audioRef.current.src.includes("full-audio.wav")) {
          audioRef.current.src = "/api/podcast/full-audio.wav";
        }
        if (timing) {
          audioRef.current.currentTime = timing.startTime;
        }
      }
      
      audioRef.current.play()
        .then(() => {
          setAudioState('playing');
        })
        .catch(err => {
          console.warn("Failed play on direct trigger:", err);
        });
    }
  };

  // Server Background pregeneration trigger
  const handleStartBackgroundPregen = async () => {
    try {
      setPregenInfo(prev => ({ ...prev, isGenerating: true, error: null }));
      const res = await fetch("/api/podcast/pregenerate", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to start generator");
      }
      setPregenInfo(prev => ({
        ...prev,
        isGenerating: true,
        error: null
      }));
    } catch (err: any) {
      setPregenInfo(prev => ({
        ...prev,
        isGenerating: false,
        error: err.message || String(err)
      }));
    }
  };

  // Reset cache to enforce new calm, professional banker voice tone
  const handleClearCacheAndReset = async () => {
    if (!window.confirm("هل ترغب في إعادة ضبط الأصوات؟ سيتم مسح الملفات المسجلة لبدء إنتاج نبرة الصوت الرصينة والهادئة للمحصل المصرفي الخبير.")) {
      return;
    }
    try {
      setPregenInfo(prev => ({ ...prev, isGenerating: true, error: null }));
      const res = await fetch("/api/podcast/clear-cache", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "فشل مسح الذاكرة التخزينية للأصوات");
      }
      
      // Clear local states
      setCacheStates({});
      setIsPlaying(false);
      setAudioState('idle');
      
      // Auto-start fresh background generation under the new prompt guidelines
      const pregenRes = await fetch("/api/podcast/pregenerate", { method: "POST" });
      const pregenData = await pregenRes.json();
      
      alert(data.message || "تم إعادة ضبط مخزن البودكاست وبدء إخراج الأصوات بالأسلوب المصرفي الرصين والهادئ!");
      
      // Fetch latest values
      fetchBackendData();
    } catch (err: any) {
      alert("عذراً، حدث خطأ أثناء مسح الأصوات: " + (err.message || String(err)));
      setPregenInfo(prev => ({ ...prev, isGenerating: false }));
    }
  };

  // Compile full centralized episode audio pack to DB cache explicitly
  const handleExplicitCompile = async () => {
    try {
      setPregenInfo(prev => ({ ...prev, isGenerating: true, error: null }));
      const res = await fetch("/api/podcast/compile", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to compile podcast");
      }
      alert("تم دمج وضغط حلقة البودكاست بالكامل وحفظها بنجاح في قاعدة بيانات المستودع التشغيلي للتشغيل الفوري بنسبة دقة متكاملة (48kHz WAV)!");
      fetchBackendData();
    } catch (err: any) {
      alert("عذراً، حدث خطأ أثناء تجميع ملفات الحلقة: " + (err.message || String(err)));
      fetchBackendData();
    }
  };

  const formatTime = (secs: number) => {
    if (isNaN(secs)) return "00:00";
    const m = Math.floor(secs / 60).toString().padStart(2, '0');
    const s = Math.floor(secs % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  // Helper graphics percentages
  const linesCount = dialogue.length;
  const currentPercentage = totalDurationSec > 0 ? Math.round((currentTimeSec / totalDurationSec) * 100) : 0;

  return (
    <div className="min-h-screen bg-[#0D0D0C] text-[#F3F4F6] font-sans antialiased selection:bg-[#E5C494] selection:text-[#0D0D0C]" dir="rtl">
      
      {/* Dynamic Header Frame */}
      <header className="border-b border-stone-800/80 bg-[#121210] sticky top-0 z-40 backdrop-blur-md bg-opacity-95">
        <div className="max-w-6xl mx-auto px-4 py-3 sm:py-4 flex flex-col sm:flex-row gap-3 sm:gap-4 items-center justify-between">
          <div className="flex items-center gap-3 text-center sm:text-right">
            <div className="h-10 w-10 rounded-lg bg-[#E5C494] flex items-center justify-center text-[#0D0D0C] shadow-lg shadow-amber-500/5 flex-shrink-0">
              <Activity className="h-5 w-5 animate-pulse" />
            </div>
            <div>
              <h1 className="text-sm sm:text-base font-bold tracking-tight text-[#E5C494]">بودكاست من داخل القطاع</h1>
              <p className="text-[9px] sm:text-3xs text-stone-500 font-mono">الحلقة #1: صراع العقد النفسي في إدارة التحصيل</p>
            </div>
          </div>
          

          
          {/* Audio Engine Mode Tag */}
          <div className="flex items-center gap-2 bg-[#181815] border border-stone-800 px-3 py-1.5 rounded-full font-mono text-xs max-w-full overflow-hidden">
            <Cpu className="h-3.5 w-3.5 flex-shrink-0 text-emerald-400 animate-pulse" />
            <span className="text-stone-400 select-none text-[11px] sm:text-xs">المحرك:</span>
            <span className="text-[#E2B875] font-bold flex items-center gap-1 text-[11px] sm:text-xs">
              صوت سحابي ذكي 🌐
            </span>
          </div>
        </div>
      </header>

      {/* Main Sandbox Frame */}
      <main className="max-w-6xl mx-auto px-4 py-6 md:py-8">
        


        {/* Dynamic Cover Card Banner banner */}
        <div className="bg-gradient-to-r from-stone-900/80 to-[#181816] border border-stone-800/80 rounded-2xl p-5 sm:p-6 md:p-8 mb-6 md:mb-8 relative overflow-hidden flex flex-col md:flex-row gap-5 md:gap-8 items-center shadow-lg shadow-black/40">
          <div className="absolute top-0 right-0 w-64 h-64 bg-amber-500/5 rounded-full blur-3xl pointer-events-none"></div>
          
          {/* Beautiful Cover Art */}
          <div className="w-36 h-36 sm:w-40 sm:h-40 md:w-48 md:h-48 rounded-xl bg-gradient-to-br from-stone-850 to-[#2c261d] border-2 border-[#E5C494]/30 shadow-xl overflow-hidden relative flex-shrink-0 flex flex-col justify-between p-3.5 sm:p-4 group">
            <div className="flex justify-between items-start">
              <span className="px-2 py-0.5 rounded text-4xs font-mono font-bold bg-[#E5C494] text-[#0D0D0C]">خاص وواقعي</span>
              <Music className="h-4 w-4 text-[#E5C494]/60" />
            </div>
            <div className="space-y-1">
              <h3 className="text-lg sm:text-xl font-black text-[#F3F4F6] tracking-tight leading-none">مِن داخل</h3>
              <h3 className="text-xl sm:text-2xl font-black text-[#E5C494] tracking-tight leading-none">القطاع</h3>
              <div className="h-1.5 w-8 bg-[#E5C494]/80 rounded-full mt-2"></div>
            </div>
            <p className="text-[9px] sm:text-3xs text-stone-500 font-mono tracking-wider leading-none">CONSUMER DEBT DEPT - SAUDI ED.</p>
          </div>

          {/* Episode Description */}
          <div className="flex-1 space-y-2.5 text-center md:text-right w-full">
            <div className="flex flex-wrap gap-1.5 items-center justify-center md:justify-start">
              <span className="px-2 py-0.5 rounded-full text-[10px] sm:text-xs font-mono bg-stone-900 border border-stone-750 text-stone-300">بودكاست إذاعي سعودي</span>
              <span className="px-2 py-0.5 rounded-full text-[10px] sm:text-xs font-mono bg-[#E5C494]/10 text-[#E5C494]">واقعية نفسية وتنظيمية عميقة</span>
            </div>
            <h2 className="text-lg sm:text-xl md:text-2xl font-bold tracking-tight text-white">{podcastMetaData.title}</h2>
            <p className="text-[#E5C494] text-xs sm:text-[13px] md:text-sm font-semibold leading-relaxed max-w-2xl">{podcastMetaData.subtitle}</p>
            <p className="text-stone-400 text-[10px] sm:text-[11px] md:text-xs leading-relaxed max-w-3xl">
              {podcastMetaData.description}
            </p>
            <div className="flex flex-wrap items-center justify-center md:justify-start gap-4 pt-1 text-3xs sm:text-xs text-stone-500 font-mono">
              <div className="flex items-center gap-1.5">
                <Users className="h-3.5 w-3.5 text-stone-400" />
                <span>التقديم: {podcastMetaData.hostName}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Grand Layout Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 md:gap-8">
          {/* COLUMN 1 & 2: TRANSCRIPT AND KARAOKE PLAYER */}
          <div className="lg:col-span-2 space-y-6">
              
              {/* Professional Unified Audio Control deck */}
              <div className="bg-[#181815] border border-stone-800 rounded-xl p-4 sm:p-5 shadow-inner">
                <div className="flex flex-col md:flex-row gap-5 items-center justify-between">
                  
                  {/* Play & skip Controls */}
                  <div className="flex flex-wrap items-center gap-3 sm:gap-4 justify-center md:justify-start w-full md:w-auto">
                    <div className="flex items-center gap-2.5 sm:gap-3 flex-shrink-0">
                      <button 
                        onClick={handlePrevLine} 
                        className="p-2 sm:p-2.5 rounded-full hover:bg-stone-800 select-none text-stone-400 hover:text-white transition-colors cursor-pointer min-h-[44px] min-w-[44px] flex items-center justify-center"
                        title="المقطع السابق"
                      >
                        <SkipBack className="h-5 w-5" />
                      </button>
                      
                      <button 
                        onClick={togglePlay} 
                        className="h-12 w-12 sm:h-14 sm:w-14 rounded-full flex items-center justify-center shadow-lg transition-transform hover:scale-105 active:scale-95 text-[#0D0D0C] bg-[#E5C494] hover:bg-[#ebceaa] cursor-pointer"
                        title={isPlaying ? "إيقاف مؤقت" : "تشغيل الآن فوراً"}
                      >
                        {audioState === 'loading' ? (
                          <RefreshCw className="h-6 w-6 animate-spin" />
                        ) : isPlaying ? (
                          <Pause className="h-5 w-5 sm:h-6 sm:w-6 fill-current" />
                        ) : (
                          <Play className="h-5 w-5 sm:h-6 sm:w-6 fill-current translate-x-[-1px] transform rotate-180" />
                        )}
                      </button>

                      <button 
                        onClick={handleNextLine} 
                        className="p-2 sm:p-2.5 rounded-full hover:bg-stone-800 select-none text-stone-400 hover:text-white transition-colors cursor-pointer min-h-[44px] min-w-[44px] flex items-center justify-center"
                        title="المقطع التالي"
                      >
                        <SkipForward className="h-5 w-5" />
                      </button>
                    </div>

                    <div className="mr-1 sm:mr-2 text-center md:text-right flex-grow sm:flex-grow-0">
                      <span className="text-[10px] block text-stone-500 font-mono leading-none mb-1">المقطع الحالي</span>
                      <span className="text-xs font-semibold text-[#E5C494] block">
                        {dialogue[playbackIndex]?.speakerLabel || "المضيف"} • فقرة {playbackIndex + 1} من {dialogue.length}
                      </span>
                    </div>
                  </div>

                  {/* Settings Bar */}
                  <div className="flex flex-wrap items-center gap-3 sm:gap-4 w-full md:w-auto justify-center md:justify-end">
                    
                    {/* Play Mode selector */}
                    <div className="flex items-center gap-1.5 bg-stone-900 border border-stone-850 px-2.5 py-1.5 rounded-lg flex-shrink-0">
                      <span className="text-[10px] font-mono text-stone-500">طريقة التشغيل:</span>
                      <select 
                        value={playbackMode}
                        onChange={(e) => {
                          const val = e.target.value as 'continuous' | 'segmented';
                          setPlaybackMode(val);
                          if (audioRef.current) {
                            audioRef.current.pause();
                            audioRef.current.src = "";
                          }
                          setIsPlaying(false);
                          setAudioState('idle');
                        }}
                        className="bg-transparent text-xs font-bold text-[#E5C494] focus:outline-none cursor-pointer"
                      >
                        <option value="segmented" className="bg-[#121210]">مجزأ (سريع فوري ⚡)</option>
                        <option value="continuous" className="bg-[#121210]">متصل مدمج (حلقة كاملة 🎧)</option>
                      </select>
                    </div>

                    {/* Play Speed selector */}
                    <div className="flex items-center gap-1.5 bg-stone-900 border border-stone-800 px-2.5 py-1.5 rounded-lg flex-shrink-0">
                      <span className="text-[10px] font-mono text-stone-500">سرعة القراءة:</span>
                      <select 
                        value={playbackSpeed}
                        onChange={(e) => setPlaybackSpeed(parseFloat(e.target.value))}
                        className="bg-transparent text-xs font-mono font-bold text-[#E5C494] focus:outline-none cursor-pointer"
                      >
                        <option value="0.75" className="bg-[#121210]">0.75x</option>
                        <option value="1.0" className="bg-[#121210]">1.0x (العادي)</option>
                        <option value="1.25" className="bg-[#121210]">1.25x</option>
                        <option value="1.5" className="bg-[#121210]">1.5x</option>
                      </select>
                    </div>

                    {/* Volume sliders */}
                    <div className="flex items-center gap-2 bg-stone-900 border border-stone-850 px-2 py-1.5 rounded-lg flex-shrink-0">
                      <button 
                        onClick={() => setIsMuted(!isMuted)} 
                        className="text-stone-400 hover:text-[#E5C494] p-1 rounded transition-colors"
                      >
                        {isMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                      </button>
                      <input 
                        type="range" 
                        min="0" 
                        max="1" 
                        step="0.1" 
                        value={volume}
                        onChange={(e) => {
                          setVolume(parseFloat(e.target.value));
                          setIsMuted(false);
                        }}
                        className="w-14 sm:w-16 accent-[#E5C494] bg-stone-800 h-1.5 rounded-lg cursor-pointer"
                        title="مستوى الصوت"
                      />
                    </div>

                    {/* Highly requested direct whole WAV Episode downloader */}
                    <a 
                      href="/api/podcast/full-audio.wav?download=true"
                      className="px-3.5 py-1.5 rounded-lg text-xs font-bold bg-[#E5C494]/10 border border-[#E5C494]/20 text-[#E5C494] hover:bg-[#E5C494]/20 transition-all flex items-center justify-center gap-1.5 cursor-pointer hover:scale-[1.02] active:scale-95 flex-grow sm:flex-grow-0"
                      title="تحميل الحلقة كاملة بصوت هادئ واقعي"
                      download="الملف_الكامل_لبودكاست_من_داخل_القطاع.wav"
                    >
                      <Download className="h-4 w-4" />
                      <span>حفظ وتحميل الحلقة</span>
                    </a>
                  </div>
                </div>

                {/* Progress Visualizer and Chapter tracking */}
                <div className="mt-5 pt-4 border-t border-stone-800/60">
                  <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 text-3xs font-mono text-stone-500 mb-2">
                    <span className="flex-shrink-0">بداية اللقاء</span>
                    <span className="text-[11px] sm:text-xs bg-stone-900 px-2.5 py-1 sm:py-0.5 rounded border border-stone-800 text-[#E5C494] max-w-full truncate text-center block flex-grow sm:flex-grow-0">
                      الفصل: {dialogue[playbackIndex]?.chapter || "المدخل الرئيسي"}
                    </span>
                    <span className="flex-shrink-0">نهاية الحلقة ({podcastMetaData.duration})</span>
                  </div>
                  
                  {/* Wave bar and progress slider combined */}
                  <div className="relative w-full h-8 bg-stone-900/60 rounded-lg overflow-hidden flex items-center border border-stone-800/50">
                    <div 
                      className="absolute top-0 right-0 h-full bg-[#E5C494]/10 transition-all duration-300 pointer-events-none"
                      style={{ width: `${currentPercentage}%` }}
                    ></div>
                    
                    {/* Simulated Wave bars */}
                    <div className="w-full h-full flex items-center justify-between px-3 relative pointer-events-none opacity-45">
                      {Array.from({ length: 48 }).map((_, i) => {
                        // High wave when active playing index triggers
                        const isActive = i / 48 * linesCount <= playbackIndex;
                        const height = Math.abs(Math.sin((i + playbackIndex) * 0.4)) * 75 + 15;
                        return (
                           <div 
                            key={i} 
                            style={{ height: `${height}%` }}
                            className={`w-0.5 rounded-full transition-all duration-450 ${isActive && isPlaying ? 'bg-[#E5C494] opacity-90 animate-pulse' : 'bg-stone-750'}`}
                          ></div>
                        );
                      })}
                    </div>

                    {/* Precise tracking handle */}
                    <input 
                      type="range"
                      min={0}
                      max={Math.floor(totalDurationSec) || 100}
                      value={Math.floor(currentTimeSec)}
                      onChange={(e) => {
                        const val = parseInt(e.target.value);
                        setCurrentTimeSec(val);
                        
                        const timings = lineTimingsRef.current;
                        if (timings && timings.length > 0) {
                          const idx = timings.findIndex(t => val >= t.startTime && val < t.endTime);
                          if (idx !== -1) {
                            const timing = timings[idx];
                            setPlaybackIndex(idx);
                            
                            if (audioRef.current) {
                              if (playbackMode === 'segmented') {
                                const targetSrc = `/api/podcast/line/${timing.id}`;
                                if (!audioRef.current.src.includes(targetSrc)) {
                                  audioRef.current.src = targetSrc;
                                }
                                try {
                                  audioRef.current.currentTime = Math.max(0, val - timing.startTime);
                                } catch (e) {}
                              } else {
                                if (!audioRef.current.src.includes("full-audio.wav")) {
                                  audioRef.current.src = "/api/podcast/full-audio.wav";
                                }
                                try {
                                  audioRef.current.currentTime = val;
                                } catch (e) {}
                              }
                              
                              if (isPlaying) {
                                audioRef.current.play().catch(e => console.warn("Failed to play on seek:", e));
                              }
                            }
                          }
                        }
                      }}
                      className="absolute inset-0 opacity-0 w-full cursor-pointer"
                    />
                  </div>
                  <div className="flex justify-between items-center mt-2 text-3xs font-mono text-[#E5C494] sm:text-2xs">
                    <span>الوقت والتقدم الحالي: {formatTime(currentTimeSec)} / {formatTime(totalDurationSec)}</span>
                    <span>نسبة الإنجاز بالحلقة: {currentPercentage}%</span>
                  </div>
                </div>
              </div>

              {/* Transcripts container */}
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row gap-2 items-start sm:items-center justify-between bg-stone-900/40 border border-stone-800/80 px-4 py-3 rounded-xl">
                  <h3 className="text-xs sm:text-sm font-bold text-stone-300 flex items-center gap-2">
                    <FileText className="h-4 w-4 text-[#E5C494] flex-shrink-0" />
                    <span>النص التفصيلي التفاعلي (اضغط على أي فقرة للتشغيل فوراً)</span>
                  </h3>
                  <span className="text-3xs bg-stone-900 font-mono text-stone-500 px-2 py-0.5 rounded self-start sm:self-auto flex-shrink-0">
                    مسجل باللهجة السعودية
                  </span>
                </div>

                {/* Main Script Scrolling viewport */}
                <div className="max-h-[550px] overflow-y-auto pr-2 space-y-4 rounded-xl border border-stone-800 p-4 bg-[#11110F]/60 scrollbar-thin scrollbar-thumb-stone-800">
                  {dialogue.map((line, idx) => {
                    const isActive = playbackIndex === idx;
                    const isHost = line.speaker === 'host';
                    
                    return (
                      <div 
                        key={line.id}
                        ref={el => { transcriptRefs.current[line.id] = el; }}
                        onClick={() => triggerLineDirect(idx)}
                        className={`p-4 rounded-xl border transition-all duration-200 cursor-pointer text-right group relative overflow-hidden ${
                          isActive 
                            ? 'bg-[#181815] border-[#E5C494] shadow-md shadow-amber-500/2' 
                            : 'bg-[#141412]/50 border-stone-900 hover:border-stone-800 hover:bg-[#141412]'
                        }`}
                      >
                        {/* Speaker marker color bar */}
                        <div className={`absolute top-0 bottom-0 right-0 w-1 ${isHost ? 'bg-amber-300' : 'bg-[#E5C494]'}`}></div>
                        
                        {/* Meta top bar */}
                        <div className="flex items-center justify-between mb-2">
                          <div className="flex items-center gap-2">
                            <span className={`h-2.5 w-2.5 rounded-full ${isHost ? 'bg-amber-300' : 'bg-[#E5C494]'}`}></span>
                            <span className={`text-2xs sm:text-xs font-bold ${isActive ? 'text-[#E5C494]' : 'text-stone-300'}`}>
                              {line.speakerLabel}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            {line.chapter && (
                              <span className="text-4xs font-mono text-stone-500 border border-stone-800 px-1.5 py-0.5 rounded bg-stone-900">
                                {line.chapter}
                              </span>
                            )}
                            <span className="text-4xs font-mono text-stone-500">#{line.id}</span>
                          </div>
                        </div>

                        {/* Interactive Speech Bubble Dialogue Text */}
                        <p className={`text-xs sm:text-[13px] leading-relaxed ${isActive ? 'text-white' : 'text-stone-300'} group-hover:text-white transition-colors`}>
                          {line.text}
                        </p>

                        {/* Special psychological psychological metadata details if available and active */}
                        {line.notes && (
                          <div className="mt-2.5 pt-2 border-t border-stone-800/60 text-2xs text-stone-400 font-mono italic flex items-center gap-1.5 bg-stone-900/30 p-1.5 rounded">
                            <Sparkles className="h-3 w-3 text-[#E5C494] flex-shrink-0" />
                            <span>{line.notes}</span>
                          </div>
                        )}
                        
                        {/* Floating visual play button indicator inside hover on line */}
                        <div className="absolute left-3 top-3 opacity-0 group-hover:opacity-100 transition-opacity">
                          <span className="text-3xs bg-[#E5C494] text-[#0D0D0C] font-semibold px-2 py-0.5 rounded flex items-center gap-1">
                            <Play className="h-2 w-2 fill-current rotate-180" />
                            <span>تشغيل</span>
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* COLUMN 3: SIDEBAR INTELLIGENCE & OFFLINE GENERATION */}
            <div className="space-y-6">
              
              {/* Card - Background Audio builder and AI Engine Status */}
              <div className="bg-[#181815] border border-stone-800 rounded-xl p-5 space-y-4">
                <div className="border-b border-stone-800 pb-3">
                  <h4 className="font-bold text-sm text-[#E5C494] flex items-center gap-2">
                    <Sliders className="h-4 w-4" />
                    <span>تخزين الذكاء الاصطناعي والأصوات</span>
                  </h4>
                  <p className="text-3xs text-stone-500 mt-1 leading-relaxed">
                    يستخدم هذا البودكاست محرك الأصوات الذكي لإخراج كلام واقعي سعودي مخصص. يتم حفظ الملفات وقاعدة البيانات للتشغيل الفوري دائمًا.
                  </p>
                </div>

                {/* Progress parameters */}
                <div className="space-y-3 font-mono text-xs text-stone-300">
                  <div className="flex justify-between">
                    <span>نسبة الحفظ التلقائي الفوري:</span>
                    <span className="text-[#E5C494] font-bold">
                      {Math.round((Object.values(cacheStates).filter(Boolean).length / dialogue.length) * 100)}%
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>عدد المقاطع منجزة الإنتاج:</span>
                    <span>{Object.values(cacheStates).filter(Boolean).length} / {dialogue.length} مقطع</span>
                  </div>
                </div>

                {/* Database Persistent Status indicator */}
                {pregenInfo.isFullyCompiled ? (
                  <div className="bg-emerald-950/20 border border-emerald-500/25 text-emerald-300 rounded-lg p-3 text-xs flex flex-col gap-1.5 animate-fade-in">
                    <div className="flex items-center gap-1.5 font-bold text-emerald-400">
                      <Database className="h-3.5 w-3.5 text-emerald-400 animate-pulse" />
                      <span>حفظ متكامل وجاهز للتشغيل 💾</span>
                    </div>
                    <p className="text-[11px] text-stone-300 leading-relaxed">
                      تم دمج وحفظ الحلقة كاملة كملف صوتي موحد ذو جودة بث عالية (48kHz WAV) في مستودع قاعدة البيانات. جاهز للتشغيل والتحميل الفوري دون أي فترات انتظار في أي وقت.
                    </p>
                    <div className="flex justify-between text-[10px] font-mono text-stone-500 mt-0.5 pt-1.5 border-t border-emerald-500/10">
                      <span>الحجم الإجمالي:</span>
                      <span>{(pregenInfo.fileSize / (1024 * 1024)).toFixed(2)} ميجابايت</span>
                    </div>
                  </div>
                ) : (
                  <div className="bg-amber-950/10 border border-amber-500/15 text-amber-300 rounded-lg p-3 text-xs flex flex-col gap-1.5">
                    <div className="flex items-center gap-1.5 font-bold text-amber-400">
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-400 animate-bounce" />
                      <span>الملف الكامل قيد الإعداد لقاعدة البيانات</span>
                    </div>
                    <p className="text-[11px] text-stone-300 leading-relaxed font-sans">
                      المقاطع المنفردة قابلة للتشغيل بشكل ممتاز وجاري تجميع وحفظ ملف البث الكامل الموحد في قاعدة البيانات التشغيلية لتأمين النقل الفوري المتصل.
                    </p>
                  </div>
                )}

                {/* Pregenerate progress display if active */}
                {pregenInfo.isGenerating && (
                  <div className="bg-stone-900 border border-stone-800/80 rounded-lg p-3 space-y-2">
                    <div className="flex justify-between items-center text-3xs">
                      <span className="text-[#E5C494] flex items-center gap-1.5">
                        <RefreshCw className="h-3 w-3 animate-spin text-amber-400" />
                        جاري كتابة وتوليد الملفات بالخلفية...
                      </span>
                      <span className="font-mono">{pregenInfo.progress} / {pregenInfo.total}</span>
                    </div>
                    <div className="w-full bg-stone-800 h-1.5 rounded-full overflow-hidden">
                      <div 
                        className="bg-gradient-to-l from-amber-400 to-[#E5C494] h-full transition-all duration-300"
                        style={{ width: `${(pregenInfo.progress / pregenInfo.total) * 100}%` }}
                      ></div>
                    </div>
                  </div>
                )}

                {/* Actions inside Cache setup */}
                <div className="space-y-2.5 pt-1">
                  <button 
                    onClick={handleStartBackgroundPregen}
                    disabled={pregenInfo.isGenerating}
                    className="w-full py-2.5 rounded-lg border border-[#E5C494]/30 bg-[#E5C494]/10 hover:bg-[#E5C494]/20 transition-all font-semibold text-xs text-[#E5C494] disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>{pregenInfo.isGenerating ? "جاري التوليد خلف الكواليس..." : "إنتاج وتخزين كامل البودكاست بالذكاء الاصطناعي"}</span>
                  </button>

                  {/* Explicit Compile full episode button: appears when all pieces are cached but not built in DB yet */}
                  {!pregenInfo.isFullyCompiled && Object.values(cacheStates).filter(Boolean).length === dialogue.length && (
                    <button 
                      onClick={handleExplicitCompile}
                      disabled={pregenInfo.isGenerating}
                      className="w-full py-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 font-semibold text-xs transition-all flex items-center justify-center gap-2 cursor-pointer animate-pulse"
                      title="دمج وحفظ ملف الحلقة الكلية الموحدة في مستودع قاعدة البيانات لتفعيل التشغيل الفوري المضمون"
                    >
                      <Database className="h-4 w-4 text-emerald-400" />
                      <span>تثبيت الدمج وحفظ الحلقة بالكامل 💾</span>
                    </button>
                  )}

                  <button 
                    onClick={handleClearCacheAndReset}
                    className="w-full py-2.5 rounded-lg border border-red-500/25 bg-red-950/15 hover:bg-red-950/30 text-rose-300 font-semibold text-xs transition-all flex items-center justify-center gap-2 cursor-pointer"
                    title="إعادة ضبط ومسح مخزن الأصوات لتثبيت النبرة الرصينة الجديدة للمحصل المصرفي"
                  >
                    <RotateCcw className="h-4 w-4 text-rose-450" />
                    <span>تحديث وإعادة ضبط نبرة الصوت 🛡️</span>
                  </button>

                  <button 
                    onClick={fetchBackendData}
                    className="w-full py-2.5 rounded-lg border border-stone-800 bg-stone-900 text-stone-400 hover:text-stone-200 transition-all text-2xs flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>تحديث حالة مخزن الأصوات</span>
                  </button>
                </div>
              </div>

              {/* Card - Core Analytical concepts mentioned */}
              <div className="bg-[#181815] border border-stone-800 rounded-xl p-5 space-y-4">
                <div className="border-b border-stone-800 pb-3">
                  <h4 className="font-bold text-sm text-[#E5C494] flex items-center gap-2">
                    <Activity className="h-4 w-4" />
                    <span>المفاهيم التنظيمية العميقة للحظر</span>
                  </h4>
                  <p className="text-3xs text-stone-500 mt-1">اضغط للتنقل السريع داخل فصول الحديث المرتبطة بكل مفهوم:</p>
                </div>

                <div className="space-y-3.5">
                  <div 
                    onClick={() => {
                      // Navigate to index 9 (Covenants concept)
                      setPlaybackIndex(9);
                      setIsPlaying(true);
                    }}
                    className="p-3 rounded-lg bg-stone-900/60 border border-stone-850 hover:border-amber-500/20 transition-all cursor-pointer group"
                  >
                    <h5 className="font-semibold text-xs text-stone-200 group-hover:text-[#E5C494]">العقد النفسي (Psychological Contract)</h5>
                    <p className="text-3xs text-stone-400 mt-1 leading-relaxed">توقعات والتزامات غير مكتوبة تصون الولاء مقابل التقدير والكرامة.</p>
                  </div>

                  <div 
                    onClick={() => {
                      // Navigate to index 18 (Silence resistance)
                      setPlaybackIndex(18);
                      setIsPlaying(true);
                    }}
                    className="p-3 rounded-lg bg-stone-900/60 border border-stone-850 hover:border-amber-500/20 transition-all cursor-pointer group"
                  >
                    <h5 className="font-semibold text-xs text-stone-200 group-hover:text-[#E5C494]">المقاومة الصامتة والانسحاب</h5>
                    <p className="text-3xs text-stone-400 mt-1 leading-relaxed">الانطواء للحد الأدنى الوظيفي لتفادي العقاب وحماية الطاقة السليبة.</p>
                  </div>

                  <div 
                    onClick={() => {
                      // Navigate to index 24 (Justice theory)
                      setPlaybackIndex(24);
                      setIsPlaying(true);
                    }}
                    className="p-3 rounded-lg bg-stone-900/60 border border-stone-850 hover:border-amber-500/20 transition-all cursor-pointer group"
                  >
                    <h5 className="font-semibold text-xs text-stone-200 group-hover:text-[#E5C494]">العدالة الثلاثية (Organizational Justice)</h5>
                    <p className="text-3xs text-stone-400 mt-1 leading-relaxed">انعدامها ينهش عقلية المنسحبين (عدالة توزيعية، إجرائية، تفاعلية).</p>
                  </div>

                  <div 
                    onClick={() => {
                      // Navigate to index 32 (Force vs emotion commitment)
                      setPlaybackIndex(32);
                      setIsPlaying(true);
                    }}
                    className="p-3 rounded-lg bg-stone-900/60 border border-stone-850 hover:border-amber-500/20 transition-all cursor-pointer group"
                  >
                    <h5 className="font-semibold text-xs text-stone-200 group-hover:text-[#E5C494]">الولاء القسري (Continuance Commitment)</h5>
                    <p className="text-3xs text-stone-400 mt-1 leading-relaxed">البقاء بدافع القروض والمسؤوليات، مقابل الموت المعنوي والانسلاخ الداخلي.</p>
                  </div>
                </div>
              </div>
            </div>
          </div>





      </main>

      {/* Aesthetic human-labeled system-logs guard */}
      <footer className="border-t border-stone-800 bg-[#0A0A09] mt-16 py-8">
        <div className="max-w-6xl mx-auto px-4 text-center md:flex justify-between items-center text-xs text-stone-500 font-mono">
          <p className="mb-2 md:mb-0">حقوق النقد والنص الأدبي محفوظة © 2026. بودكاست من داخل القطاع.</p>
          <div className="flex items-center justify-center gap-4">
            <span>توازن وعقد العمل النفسي</span>
            <span>•</span>
            <span>العدالة ضرورة تشغيلية</span>
          </div>
        </div>
      </footer>

    </div>
  );
}
