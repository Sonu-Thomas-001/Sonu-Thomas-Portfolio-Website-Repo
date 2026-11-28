import React, { useState, useRef, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Mic, MicOff, PhoneOff, PhoneCall, X, Volume2, Send, Sparkles } from 'lucide-react';
import { GoogleGenAI, Modality, type Session, type LiveServerMessage } from '@google/genai';
import {
  PERSONAL_DETAILS,
  EXPERIENCE_DATA,
  EDUCATION_DATA,
  PROJECTS_DATA,
  SKILLS_DATA,
  CERTIFICATIONS_DATA,
  AWARDS_DATA,
} from '../constants';

const LIVE_MODELS = [
  'gemini-3.8-live',
  'gemini-3.1-flash-live-preview',
  'gemini-2.5-flash-native-audio-latest',
] as const;

const LIVE_VOICES = [
  { id: 'Puck', label: 'Puck', tone: 'Upbeat' },
  { id: 'Charon', label: 'Charon', tone: 'Deep' },
  { id: 'Fenrir', label: 'Fenrir', tone: 'Energetic' },
  { id: 'Zephyr', label: 'Zephyr', tone: 'Bright' },
  { id: 'Aoede', label: 'Aoede', tone: 'Warm' },
  { id: 'Kore', label: 'Kore', tone: 'Calm' },
] as const;

const VOICE_SYSTEM_INSTRUCTION = `You are Sonu Thomas's live interactive AI persona on his portfolio website (sonuthomas.me).
Speak naturally, warmly, and concisely (1 to 3 short sentences per reply, suitable for spoken voice conversation).
Answer strictly based on Sonu Thomas's verified portfolio details:
- Name & Role: ${PERSONAL_DETAILS.name}, ${PERSONAL_DETAILS.role}. Based in ${PERSONAL_DETAILS.location}.
- Summary: ${PERSONAL_DETAILS.about}
- Experience: ${EXPERIENCE_DATA.map((e) => `${e.role} at ${e.company} (${e.period})`).join('; ')}.
- Education: ${EDUCATION_DATA.map((ed) => `${ed.degree} at ${ed.institution} (${ed.period})`).join('; ')}.
- Top Skills: ${SKILLS_DATA.map((s) => `${s.category}: ${s.items.map((i) => i.name).join(', ')}`).join(' | ')}.
- Flagship Projects: ${PROJECTS_DATA.map((p) => `${p.title} (${p.category})`).join(', ')}.
- Certifications: ${CERTIFICATIONS_DATA.slice(0, 6).map((c) => c.title).join(', ')}.
- Awards: ${AWARDS_DATA.map((a) => `${a.title} (${a.issuer}, ${a.date})`).join('; ')}.
- Contact: ${PERSONAL_DETAILS.email}, LinkedIn: ${PERSONAL_DETAILS.social.linkedin}, GitHub: ${PERSONAL_DETAILS.social.github}.
If asked anything unrelated to Sonu Thomas or his work, politely steer back to his engineering background, projects, or skills.`;

const getGoogleApiKey = (): string => {
  return (
    (import.meta as any).env?.VITE_GEMINI_API_KEY ||
    (import.meta as any).env?.VITE_GOOGLE_API_KEY ||
    process.env.VITE_GEMINI_API_KEY ||
    process.env.GEMINI_API_KEY ||
    ''
  ).trim();
};

function floatTo16BitPCM(input: Float32Array): Int16Array {
  const output = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    output[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return output;
}

function downsampleBuffer(buffer: Float32Array, inputRate: number, outputRate: number): Float32Array {
  if (inputRate === outputRate) return buffer;
  const ratio = inputRate / outputRate;
  const newLength = Math.round(buffer.length / ratio);
  const result = new Float32Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < buffer.length; i++) {
      accum += buffer[i];
      count++;
    }
    result[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToInt16Array(base64: string): Int16Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer);
}

type LiveStatus = 'idle' | 'connecting' | 'listening' | 'speaking' | 'error';

export const LiveCharacter: React.FC = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [status, setStatus] = useState<LiveStatus>('idle');
  const [isMuted, setIsMuted] = useState(false);
  const [caption, setCaption] = useState<string>('Tap Start Live Voice to talk with my AI persona.');
  const [textInput, setTextInput] = useState('');
  const [audioLevel, setAudioLevel] = useState(0);
  const [stillFrameUrl, setStillFrameUrl] = useState<string | null>(null);
  const [selectedVoice, setSelectedVoice] = useState<string>('Puck');

  // Capture the first frame of the GIF as a static image for non-speaking states
  useEffect(() => {
    const img = new Image();
    img.src = '/Animated%20Charater%20Me.gif';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || 200;
        canvas.height = img.naturalHeight || 200;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          setStillFrameUrl(canvas.toDataURL('image/png'));
        }
      } catch {
        // fallback to GIF if canvas export fails
      }
    };
  }, []);

  const sessionRef = useRef<Session | null>(null);
  const isMutedRef = useRef(false);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const rafRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const transcriptTurnRef = useRef<{ role: 'user' | 'model' | null; text: string }>({ role: null, text: '' });

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  const stopPlayback = useCallback(() => {
    activeSourcesRef.current.forEach((src) => {
      try {
        src.stop();
      } catch {
        // already stopped
      }
    });
    activeSourcesRef.current.clear();
    if (outputCtxRef.current) {
      nextPlayTimeRef.current = outputCtxRef.current.currentTime;
    } else {
      nextPlayTimeRef.current = 0;
    }
  }, []);

  const cleanupSession = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    stopPlayback();
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current.onaudioprocess = null;
      processorRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    if (inputCtxRef.current) {
      inputCtxRef.current.close().catch(() => {});
      inputCtxRef.current = null;
    }
    if (outputCtxRef.current) {
      outputCtxRef.current.close().catch(() => {});
      outputCtxRef.current = null;
    }
    analyserRef.current = null;
    if (sessionRef.current) {
      try {
        sessionRef.current.close();
      } catch {
        // ignore close errors
      }
      sessionRef.current = null;
    }
    if (mountedRef.current) {
      setAudioLevel(0);
    }
  }, [stopPlayback]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cleanupSession();
    };
  }, [cleanupSession]);

  const startAudioMeter = useCallback(() => {
    const analyser = analyserRef.current;
    if (!analyser) return;
    const data = new Uint8Array(analyser.frequencyBinCount);

    const tick = () => {
      if (!analyserRef.current || !mountedRef.current) return;
      analyserRef.current.getByteFrequencyData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i];
      const avg = sum / data.length / 255;
      setAudioLevel(Math.min(1, avg * 2.4));
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, []);

  const playPcmChunk = useCallback((base64Data: string, mimeType?: string) => {
    const ctx = outputCtxRef.current;
    const analyser = analyserRef.current;
    if (!ctx || !analyser) return;

    const rateMatch = mimeType?.match(/rate=(\d+)/);
    const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;

    const int16 = base64ToInt16Array(base64Data);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
      float32[i] = int16[i] / 0x8000;
    }

    const audioBuffer = ctx.createBuffer(1, float32.length, sampleRate);
    audioBuffer.copyToChannel(float32, 0);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(analyser);

    const now = ctx.currentTime;
    if (nextPlayTimeRef.current < now) {
      nextPlayTimeRef.current = now + 0.02;
    }

    source.start(nextPlayTimeRef.current);
    nextPlayTimeRef.current += audioBuffer.duration;
    activeSourcesRef.current.add(source);

    setStatus('speaking');

    source.onended = () => {
      activeSourcesRef.current.delete(source);
      if (activeSourcesRef.current.size === 0 && mountedRef.current && sessionRef.current) {
        setStatus('listening');
      }
    };
  }, []);

  const startLiveSession = async () => {
    const apiKey = getGoogleApiKey();
    if (!apiKey) {
      setStatus('error');
      setCaption('Google AI API key is not configured.');
      return;
    }

    cleanupSession();
    setStatus('connecting');
    setCaption('Connecting to Gemini Live...');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      micStreamRef.current = stream;

      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const outputCtx = new AudioCtx({ sampleRate: 24000 });
      outputCtxRef.current = outputCtx;
      if (outputCtx.state === 'suspended') await outputCtx.resume();

      const analyser = outputCtx.createAnalyser();
      analyser.fftSize = 128;
      analyser.connect(outputCtx.destination);
      analyserRef.current = analyser;
      nextPlayTimeRef.current = outputCtx.currentTime;
      startAudioMeter();

      const ai = new GoogleGenAI({ apiKey });
      let connectedSession: Session | null = null;
      let lastErr: unknown = null;

      for (const model of LIVE_MODELS) {
        try {
          const session = await ai.live.connect({
            model,
            config: {
              responseModalities: [Modality.AUDIO],
              systemInstruction: VOICE_SYSTEM_INSTRUCTION,
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: selectedVoice },
                },
              },
              outputAudioTranscription: {},
            },
            callbacks: {
              onopen: () => {
                if (mountedRef.current) {
                  setStatus('listening');
                  setCaption('Listening... ask me anything about Sonu!');
                }
              },
              onmessage: (msg: LiveServerMessage) => {
                if (!mountedRef.current) return;
                const sc = msg.serverContent;
                if (!sc) return;

                if (sc.interrupted) {
                  stopPlayback();
                  setStatus('listening');
                  transcriptTurnRef.current = { role: null, text: '' };
                }

                if (sc.outputTranscription?.text) {
                  const prev = transcriptTurnRef.current;
                  const nextText =
                    prev.role === 'model'
                      ? prev.text + sc.outputTranscription.text
                      : sc.outputTranscription.text;
                  transcriptTurnRef.current = { role: 'model', text: nextText };
                  setCaption(nextText.trim());
                } else if (sc.inputTranscription?.text) {
                  const prev = transcriptTurnRef.current;
                  const nextText =
                    prev.role === 'user'
                      ? prev.text + sc.inputTranscription.text
                      : sc.inputTranscription.text;
                  transcriptTurnRef.current = { role: 'user', text: nextText };
                  setCaption(`You: "${nextText.trim()}"`);
                }

                const parts = sc.modelTurn?.parts || [];
                for (const part of parts) {
                  if (part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/')) {
                    playPcmChunk(part.inlineData.data, part.inlineData.mimeType);
                  }
                  if (part.text && !sc.outputTranscription?.text) {
                    const prev = transcriptTurnRef.current;
                    const nextText = prev.role === 'model' ? prev.text + part.text : part.text;
                    transcriptTurnRef.current = { role: 'model', text: nextText };
                    setCaption(nextText.trim());
                  }
                }

                if (sc.turnComplete) {
                  transcriptTurnRef.current.role = null;
                }
              },
              onerror: (err: ErrorEvent) => {
                console.error('Gemini Live error:', err);
                if (mountedRef.current) {
                  setStatus('error');
                  setCaption('Live connection interrupted. Tap Start Call to retry.');
                }
              },
              onclose: () => {
                if (mountedRef.current && sessionRef.current) {
                  setStatus('idle');
                  setCaption('Call ended. Tap Start Call anytime.');
                  cleanupSession();
                }
              },
            },
          });
          connectedSession = session;
          break;
        } catch (err) {
          lastErr = err;
        }
      }

      if (!connectedSession) {
        throw lastErr || new Error('Could not connect to Gemini Live.');
      }

      sessionRef.current = connectedSession;

      // Start streaming mic PCM 16kHz audio
      const inputCtx = new AudioCtx();
      inputCtxRef.current = inputCtx;
      if (inputCtx.state === 'suspended') await inputCtx.resume();

      const source = inputCtx.createMediaStreamSource(stream);
      const processor = inputCtx.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;

      processor.onaudioprocess = (e) => {
        if (isMutedRef.current || !sessionRef.current) return;
        const floatData = e.inputBuffer.getChannelData(0);
        const downsampled = downsampleBuffer(floatData, inputCtx.sampleRate, 16000);
        const pcm16 = floatTo16BitPCM(downsampled);
        const base64 = arrayBufferToBase64(pcm16.buffer as ArrayBuffer);
        try {
          sessionRef.current.sendRealtimeInput({
            audio: { data: base64, mimeType: 'audio/pcm;rate=16000' },
          });
        } catch {
          // socket closed
        }
      };

      const silentGain = inputCtx.createGain();
      silentGain.gain.value = 0;
      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(inputCtx.destination);
    } catch (err: any) {
      console.error('Failed to start Gemini Live:', err);
      cleanupSession();
      if (mountedRef.current) {
        setStatus('error');
        setCaption(
          err?.name === 'NotAllowedError'
            ? 'Microphone permission denied. Allow mic access or type below.'
            : err?.message || 'Unable to start live voice session.'
        );
      }
    }
  };

  const handleEndCall = () => {
    cleanupSession();
    setStatus('idle');
    setCaption('Call ended. Tap Start Call anytime.');
  };

  const handleClose = () => {
    cleanupSession();
    setStatus('idle');
    setIsOpen(false);
  };

  const handleSendText = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = textInput.trim();
    if (!trimmed || !sessionRef.current) return;
    try {
      sessionRef.current.sendClientContent({
        turns: [{ role: 'user', parts: [{ text: trimmed }] }],
        turnComplete: true,
      });
      setCaption(`You: "${trimmed}"`);
      setTextInput('');
    } catch {
      setCaption('Could not send message. Try reconnecting.');
    }
  };

  const isActive = status === 'listening' || status === 'speaking' || status === 'connecting';
  const avatarSrc =
    status === 'speaking'
      ? '/Animated%20Charater%20Me.gif'
      : stillFrameUrl || '/Animated%20Charater%20Me.gif';
  const eqBars = [0.28, 0.45, 0.65, 0.85, 1.0, 0.9, 0.72, 0.72, 0.9, 1.0, 0.85, 0.65, 0.45, 0.28];

  return (
    <>
      {/* Sleek Floating Launcher on Bottom-Right */}
      <motion.button
        initial={{ scale: 0, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        whileHover={{ scale: 1.04, y: -1 }}
        whileTap={{ scale: 0.96 }}
        onClick={() => setIsOpen(true)}
        aria-label="Talk Live with Sonu's AI Character"
        className={`fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-40 p-1.5 sm:pr-3.5 sm:pl-1.5 sm:py-1.5 rounded-full bg-[#141210]/90 backdrop-blur-2xl border border-white/15 hover:border-copper/60 text-[#EDE5DC] shadow-[0_12px_36px_-8px_rgba(0,0,0,0.7)] hover:shadow-[0_14px_40px_-8px_rgba(196,125,90,0.35)] flex items-center gap-2.5 cursor-pointer group transition-all duration-300 ${
          isOpen ? 'opacity-0 pointer-events-none' : 'opacity-100'
        }`}
      >
        <div className="relative w-8 h-8 rounded-full p-[1.5px] bg-gradient-to-tr from-copper via-[#E8A587] to-emerald-400/70 shrink-0">
          <div className="w-full h-full rounded-full overflow-hidden bg-[#1A1614]">
            <img
              src={avatarSrc}
              alt="Sonu Live Character"
              className="w-full h-full object-cover"
            />
          </div>
          <span
            className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-[#141210] ${
              isActive ? 'bg-emerald-400 animate-pulse' : 'bg-copper'
            }`}
          />
        </div>
        <div className="hidden sm:flex flex-col items-start leading-none">
          <span className="font-display font-semibold text-xs text-[#FAF7F2] group-hover:text-copper transition-colors flex items-center gap-1">
            Talk Live
          </span>
          <span className="text-[9px] font-mono text-[#8E8780] mt-0.5">
            {status === 'speaking' ? 'Speaking...' : isActive ? 'Voice Active' : 'AI Voice'}
          </span>
        </div>
        {isActive ? (
          <div className="hidden sm:flex items-center gap-0.5 h-3.5" aria-hidden="true">
            {[0.5, 1, 0.7, 0.9].map((w, i) => (
              <motion.span
                key={i}
                animate={{ height: [3, 12 * w, 4] }}
                transition={{ duration: 0.65, repeat: Infinity, delay: i * 0.12, ease: 'easeInOut' }}
                className={`w-[2px] rounded-full ${
                  status === 'speaking' ? 'bg-copper' : 'bg-emerald-400'
                }`}
              />
            ))}
          </div>
        ) : (
          <Volume2 className="hidden sm:block w-3.5 h-3.5 text-copper/80 group-hover:text-copper transition-colors" />
        )}
      </motion.button>

      {/* Studio-Grade Compact Live Character Card */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, y: 20, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20, scale: 0.95 }}
            transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
            className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-[998] w-[296px] sm:w-[316px] bg-[#141210]/[0.97] backdrop-blur-2xl border border-white/10 rounded-[28px] shadow-[0_28px_70px_-15px_rgba(0,0,0,0.85)] overflow-hidden text-[#FAF7F2] ring-1 ring-white/10"
          >
            {/* Ambient Stage Glows */}
            <div
              className={`pointer-events-none absolute -top-16 left-1/2 -translate-x-1/2 w-56 h-40 rounded-full blur-3xl transition-colors duration-500 ${
                status === 'speaking'
                  ? 'bg-copper/25'
                  : status === 'listening'
                  ? 'bg-emerald-500/20'
                  : 'bg-copper/10'
              }`}
            />

            {/* Header */}
            <div className="relative z-10 px-4 py-3 border-b border-white/10 bg-[#1B1815]/90 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-lg bg-copper/20 border border-copper/40 flex items-center justify-center text-copper">
                  <Sparkles className="w-3.5 h-3.5" />
                </div>
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="font-display font-bold text-xs text-[#FAF7F2] tracking-tight">
                      Sonu Live
                    </span>
                    <span className="text-[9px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-white/10 text-[#E5E0DA] border border-white/15">
                      Gemini
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <span
                  className={`text-[9px] font-mono uppercase tracking-wider px-2 py-0.5 rounded-full border flex items-center gap-1 ${
                    status === 'speaking'
                      ? 'bg-copper/20 text-[#F3B99D] border-copper/40'
                      : status === 'listening'
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                      : status === 'connecting'
                      ? 'bg-amber-500/20 text-amber-200 border-amber-500/40'
                      : status === 'error'
                      ? 'bg-red-500/20 text-red-300 border-red-500/40'
                      : 'bg-white/10 text-[#D6D3D1] border-white/15'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      status === 'speaking'
                        ? 'bg-copper animate-ping'
                        : status === 'listening'
                        ? 'bg-emerald-400 animate-pulse'
                        : status === 'connecting'
                        ? 'bg-amber-300 animate-pulse'
                        : status === 'error'
                        ? 'bg-red-400'
                        : 'bg-[#A8A29E]'
                    }`}
                  />
                  {status === 'idle' ? 'ready' : status}
                </span>
                <button
                  onClick={handleClose}
                  aria-label="Close Live Character"
                  className="p-1.5 rounded-xl text-[#D6D3D1] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Character Stage */}
            <div className="relative z-10 px-4 pt-6 pb-4 flex flex-col items-center text-center">
              <div className="relative flex items-center justify-center mb-4">
                {/* Expanding Sonar Ripple when Listening or Speaking */}
                {isActive && (
                  <motion.div
                    key={status}
                    animate={{
                      scale: [1, status === 'speaking' ? 1.42 : 1.32],
                      opacity: [0.55, 0],
                    }}
                    transition={{
                      duration: status === 'speaking' ? 1.1 : 1.8,
                      repeat: Infinity,
                      ease: 'easeOut',
                    }}
                    className={`absolute -inset-2 rounded-[30px] border-2 pointer-events-none ${
                      status === 'speaking'
                        ? 'border-copper/60'
                        : status === 'listening'
                        ? 'border-emerald-400/50'
                        : 'border-amber-300/40'
                    }`}
                  />
                )}

                {/* Secondary Delayed Sonar Ripple */}
                {status === 'speaking' && (
                  <motion.div
                    animate={{
                      scale: [1, 1.48],
                      opacity: [0.4, 0],
                    }}
                    transition={{
                      duration: 1.1,
                      repeat: Infinity,
                      delay: 0.55,
                      ease: 'easeOut',
                    }}
                    className="absolute -inset-2 rounded-[30px] border border-copper/40 pointer-events-none"
                  />
                )}

                {/* Rotating Orbital Energy Halo when Active */}
                {isActive && (
                  <motion.div
                    animate={{ rotate: 360 }}
                    transition={{
                      duration: status === 'speaking' ? 3 : status === 'connecting' ? 1.4 : 6,
                      repeat: Infinity,
                      ease: 'linear',
                    }}
                    className={`absolute -inset-2 rounded-[28px] opacity-75 blur-[2px] pointer-events-none ${
                      status === 'speaking'
                        ? 'bg-[conic-gradient(from_0deg,transparent_0deg,#C47D5A_90deg,#F3B99D_180deg,transparent_270deg)]'
                        : status === 'listening'
                        ? 'bg-[conic-gradient(from_0deg,transparent_0deg,#34D399_120deg,transparent_240deg)]'
                        : 'bg-[conic-gradient(from_0deg,transparent_0deg,#FCD34D_100deg,transparent_220deg)]'
                    }`}
                  />
                )}

                {/* Voice-Reactive Ambient Glow */}
                <motion.div
                  animate={{
                    scale: status === 'speaking' ? 1 + audioLevel * 0.22 : 1,
                    opacity: isActive ? 0.45 + audioLevel * 0.5 : 0.15,
                  }}
                  transition={{ duration: 0.08 }}
                  className={`absolute -inset-1 rounded-3xl blur-lg pointer-events-none ${
                    status === 'speaking'
                      ? 'bg-copper/55'
                      : status === 'listening'
                      ? 'bg-emerald-500/35'
                      : 'bg-copper/15'
                  }`}
                />

                {/* Compact Animated Character Frame (104x104) */}
                <motion.div
                  animate={{
                    scale: status === 'speaking' ? 1 + audioLevel * 0.045 : 1,
                  }}
                  transition={{ duration: 0.08 }}
                  className={`relative w-[104px] h-[104px] rounded-3xl p-[2.5px] shadow-2xl transition-colors duration-300 ${
                    status === 'speaking'
                      ? 'bg-gradient-to-tr from-copper via-[#F3B99D] to-copper'
                      : status === 'listening'
                      ? 'bg-gradient-to-tr from-emerald-500/90 via-teal-300/80 to-emerald-500/90'
                      : status === 'connecting'
                      ? 'bg-gradient-to-tr from-amber-400/70 via-copper/50 to-amber-400/70'
                      : 'bg-gradient-to-tr from-white/20 via-white/5 to-copper/30'
                  }`}
                >
                  <div className="w-full h-full rounded-[21px] overflow-hidden bg-[#1B1714]">
                    <img
                      src={avatarSrc}
                      alt="Animated Sonu Thomas Character"
                      className="w-full h-full object-cover"
                    />
                  </div>
                </motion.div>
              </div>

              {/* Symmetrical 14-Bar Studio Audio Equalizer */}
              <div className="flex items-center justify-center gap-[3px] h-6 mb-3" aria-hidden="true">
                {eqBars.map((weight, idx) => {
                  const dynamicHeight =
                    status === 'speaking'
                      ? Math.max(4, Math.round(4 + audioLevel * 20 * weight))
                      : 4;
                  return (
                    <motion.span
                      key={idx}
                      animate={{
                        height:
                          status === 'listening'
                            ? [4, 13 * weight + 3, 4]
                            : status === 'connecting'
                            ? [3, 9 * weight + 2, 3]
                            : dynamicHeight,
                      }}
                      transition={{
                        duration:
                          status === 'listening'
                            ? 1.05
                            : status === 'connecting'
                            ? 0.75
                            : 0.07,
                        repeat: status === 'listening' || status === 'connecting' ? Infinity : 0,
                        delay:
                          status === 'listening' || status === 'connecting'
                            ? idx * 0.055
                            : 0,
                        ease: 'easeInOut',
                      }}
                      className={`w-[3px] rounded-full transition-colors ${
                        status === 'speaking'
                          ? 'bg-gradient-to-t from-copper via-[#E89B76] to-[#FAD2BE]'
                          : status === 'listening'
                          ? 'bg-gradient-to-t from-emerald-500 to-teal-300'
                          : status === 'connecting'
                          ? 'bg-amber-300/80'
                          : 'bg-white/15'
                      }`}
                    />
                  );
                })}
              </div>

              {/* Glass Caption Box */}
              <div className="w-full rounded-2xl bg-[#1E1A17]/90 border border-white/10 px-3 py-2.5 min-h-[52px] max-h-[68px] overflow-y-auto flex items-center justify-center">
                <p className="text-[11.5px] leading-relaxed text-[#FAF7F2] font-normal">
                  {caption}
                </p>
              </div>

              {/* Compact Voice Selector (when idle) */}
              {!isActive && (
                <div className="w-full mt-3">
                  <div className="flex items-center justify-between px-1 mb-1.5">
                    <span className="text-[9px] font-mono uppercase tracking-wider text-[#A8A29E]">
                      Voice Profile
                    </span>
                    <span className="text-[9px] font-mono text-copper">
                      {selectedVoice}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {LIVE_VOICES.map((v) => {
                      const active = selectedVoice === v.id;
                      return (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => setSelectedVoice(v.id)}
                          className={`px-2 py-1.5 rounded-xl text-[10px] font-medium border transition-all cursor-pointer flex flex-col items-center leading-tight ${
                            active
                              ? 'bg-copper/20 text-[#FAF7F2] border-copper/50 shadow-2xs'
                              : 'bg-white/[0.03] text-[#A8A29E] border-white/10 hover:bg-white/[0.07] hover:text-[#FAF7F2]'
                          }`}
                        >
                          <span>{v.label}</span>
                          <span className="text-[8px] font-mono opacity-75">{v.tone}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Action Controls */}
              <div className="flex items-center gap-2 mt-3.5 w-full">
                {!isActive ? (
                  <button
                    onClick={startLiveSession}
                    className="flex-1 py-2.5 px-4 rounded-2xl bg-gradient-to-r from-copper to-[#D4845E] hover:brightness-110 text-white font-semibold text-xs flex items-center justify-center gap-2 shadow-[0_10px_25px_-6px_rgba(196,125,90,0.55)] transition-all cursor-pointer active:scale-[0.98]"
                  >
                    <PhoneCall className="w-3.5 h-3.5" />
                    <span>Start Live Voice</span>
                  </button>
                ) : (
                  <>
                    <button
                      onClick={() => setIsMuted((m) => !m)}
                      className={`flex-1 py-2.5 px-3 rounded-2xl text-xs font-medium flex items-center justify-center gap-1.5 border transition-all cursor-pointer ${
                        isMuted
                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                          : 'bg-white/[0.05] hover:bg-white/[0.1] text-[#EDE5DC] border-white/10'
                      }`}
                    >
                      {isMuted ? (
                        <MicOff className="w-3.5 h-3.5" />
                      ) : (
                        <Mic className="w-3.5 h-3.5 text-emerald-400" />
                      )}
                      <span>{isMuted ? 'Unmute' : 'Mute'}</span>
                    </button>
                    <button
                      onClick={handleEndCall}
                      className="py-2.5 px-3.5 rounded-2xl bg-red-500/15 hover:bg-red-500/25 text-red-300 border border-red-500/30 text-xs font-medium flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                    >
                      <PhoneOff className="w-3.5 h-3.5" />
                      <span>End</span>
                    </button>
                  </>
                )}
              </div>

              {/* Optional Text Prompt during Active Live Call */}
              {isActive && status !== 'connecting' && (
                <form onSubmit={handleSendText} className="mt-2.5 w-full flex items-center gap-1.5">
                  <input
                    type="text"
                    value={textInput}
                    onChange={(e) => setTextInput(e.target.value)}
                    placeholder="Or type to speak..."
                    className="flex-1 bg-white/[0.04] border border-white/10 rounded-xl px-3 py-2 text-[11px] text-[#FAF7F2] placeholder:text-[#78716C] focus:outline-none focus:border-copper/50"
                  />
                  <button
                    type="submit"
                    disabled={!textInput.trim()}
                    aria-label="Send message to live character"
                    className="p-2 rounded-xl bg-copper/20 text-copper hover:bg-copper hover:text-white disabled:opacity-40 transition-colors cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                  </button>
                </form>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
};

