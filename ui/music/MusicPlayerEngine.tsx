import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import {
  musicTrackPlaybackKey,
  musicTrackPlaybackUrl,
} from "../telegram/fetchTelegramUserProfile";
import { logPageDisplay } from "../pageDisplayLog";
import { getMusicAudioElement } from "./musicAudioElement";
import {
  musicPlaybackNeedsAuthenticatedFetch,
  musicPlaybackUseStreamingElementSrc,
  resolveMusicPlaybackObjectUrl,
  revokeMusicPlaybackObjectUrl,
} from "./musicPlaybackFetch";
import {
  consumeMusicSeek,
  getMusicPlayer,
  handleMusicEnded,
  reportMusicBuffered,
  reportMusicTime,
  seekMusicSeconds,
  setMusicPlaying,
  subscribeMusicPlayer,
} from "./musicPlayerStore";

const MEDIA_ERR_NETWORK = 2;
const MEDIA_ERR_DECODE = 3;
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;
const MAX_RECOVER_ATTEMPTS = 3;

/**
 * Prefer a finite element duration, then Telegram metadata.
 * Never treat seekable/buffered end as the track length while metadata exists —
 * progressive streams with Accept-Ranges: none report seekable ≈ buffered (e.g. 2s)
 * long before the real duration is known, which shifts the scrubber and clamps seeks.
 */
function mediaDurationSec(audio: HTMLAudioElement, fallback: number): number {
  const fallbackSec = Number.isFinite(fallback) && fallback > 0 ? fallback : 0;
  const duration = audio.duration;
  if (Number.isFinite(duration) && duration > 0) {
    // Chromium sometimes estimates a tiny duration from the first buffer window.
    if (fallbackSec > 0 && duration + 1 < fallbackSec * 0.5) return fallbackSec;
    return duration;
  }
  if (fallbackSec > 0) return fallbackSec;
  try {
    if (audio.seekable && audio.seekable.length > 0) {
      const end = audio.seekable.end(audio.seekable.length - 1);
      if (Number.isFinite(end) && end > 0) return end;
    }
  } catch {
    // ignore
  }
  return 0;
}

function applyCurrentTime(audio: HTMLAudioElement, seconds: number): boolean {
  try {
    audio.currentTime = Math.max(0, seconds);
    return true;
  } catch {
    return false;
  }
}

function withCacheBust(src: string, attempt: number): string {
  const join = src.includes("?") ? "&" : "?";
  return `${src}${join}_mr=${attempt}_${Date.now()}`;
}

/** Bust shared/CDN caches so a prior Range/partial body is never reused as the full track. */
function withStreamCacheBust(src: string): string {
  if (src.startsWith("blob:") || src.startsWith("data:")) return src;
  const join = src.includes("?") ? "&" : "?";
  return `${src}${join}_mt=${Date.now()}`;
}

/**
 * Dedicated HTMLAudioElement — never shares the voice-call AudioContext.
 * Music and group/private calls can play at the same time.
 */
export function MusicPlayerEngine(): null {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const loadedKeyRef = useRef<string>("");
  const loadedIndexRef = useRef(-1);
  const loadSeqRef = useRef(0);
  const loadStartedAtRef = useRef(0);
  const lastGoodTimeRef = useRef(0);
  const recoverAttemptsRef = useRef(0);
  const recoveringRef = useRef(false);
  const blobUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;

    const audio = getMusicAudioElement();
    if (!audio) return;
    audioRef.current = audio;
    audio.preload = "auto";

    const revokeBlobUrl = () => {
      revokeMusicPlaybackObjectUrl(blobUrlRef.current);
      blobUrlRef.current = null;
    };

    const setAudioCrossOriginForSrc = (playSrc: string) => {
      if (playSrc.startsWith("blob:") || playSrc.startsWith("data:")) {
        audio.removeAttribute("crossorigin");
        return;
      }
      audio.crossOrigin = "use-credentials";
    };

    const beginTrackLoad = (seq: number, key: string, trackIndex: number, playSrc: string) => {
      if (seq !== loadSeqRef.current) return;
      loadedKeyRef.current = key;
      loadedIndexRef.current = trackIndex;
      setAudioCrossOriginForSrc(playSrc);
      audio.pause();
      audio.src = playSrc;
      if (playSrc.startsWith("blob:")) {
        blobUrlRef.current = playSrc;
      } else {
        blobUrlRef.current = null;
      }
      audio.load();
      attachReadyOnce(seq, () => {
        if (seq !== loadSeqRef.current) return;
        logPageDisplay("music_track_canplay", {
          key,
          trackIndex,
          elapsedMs: Date.now() - loadStartedAtRef.current,
          readyState: audio.readyState,
          bufferedSec: (() => {
            try {
              const b = audio.buffered;
              return b?.length ? b.end(b.length - 1) : 0;
            } catch {
              return 0;
            }
          })(),
        });
        reportBuffer();
        applyPlayback();
      });
      tryPlay();
    };

    const clearAudioForTrackSwap = () => {
      audio.pause();
      revokeBlobUrl();
      audio.removeAttribute("src");
      audio.load();
      loadedKeyRef.current = "";
      loadedIndexRef.current = -1;
    };

    const loadTrack = (snap: ReturnType<typeof getMusicPlayer>, track: NonNullable<(typeof snap.tracks)[number]>) => {
      const key = musicTrackPlaybackKey(track);
      const trackIndex = snap.index;
      const seq = ++loadSeqRef.current;
      loadStartedAtRef.current = Date.now();
      recoverAttemptsRef.current = 0;
      recoveringRef.current = false;
      lastGoodTimeRef.current = 0;
      clearAudioForTrackSwap();
      const src = musicTrackPlaybackUrl(track);
      const streamSrc = musicPlaybackUseStreamingElementSrc(src);
      logPageDisplay("music_track_load_start", {
        key,
        trackIndex,
        playing: snap.playing,
        streamingElementSrc: streamSrc,
        needsAuthenticatedFetch: musicPlaybackNeedsAuthenticatedFetch(src),
        srcHost: (() => {
          try {
            return new URL(src, window.location.href).host;
          } catch {
            return null;
          }
        })(),
      });
      if (streamSrc) {
        beginTrackLoad(seq, key, trackIndex, withStreamCacheBust(src));
        return;
      }
      if (musicPlaybackNeedsAuthenticatedFetch(src)) {
        void resolveMusicPlaybackObjectUrl(src, `${key}#${trackIndex}`)
          .then((objectUrl) => {
            beginTrackLoad(seq, key, trackIndex, objectUrl);
          })
          .catch((err: unknown) => {
            if (seq !== loadSeqRef.current) return;
            logPageDisplay("music_playback_fetch_failed", {
              key,
              trackIndex,
              message: err instanceof Error ? err.message : String(err),
            });
            setMusicPlaying(false);
          });
        return;
      }
      beginTrackLoad(seq, key, trackIndex, withStreamCacheBust(src));
    };

    let appliedVolume = audio.volume;
    let volumeRaf = 0;
    const tickVolume = () => {
      const snap = getMusicPlayer();
      const target = snap.muted ? 0 : snap.volume;
      appliedVolume += (target - appliedVolume) * 0.22;
      if (Math.abs(target - appliedVolume) < 0.003) appliedVolume = target;
      audio.volume = Math.max(0, Math.min(1, appliedVolume));
      volumeRaf = requestAnimationFrame(tickVolume);
    };
    volumeRaf = requestAnimationFrame(tickVolume);

    const resolveDuration = () => {
      const snap = getMusicPlayer();
      const trackDur = Number(snap.tracks[snap.index]?.duration_sec);
      const meta = Number.isFinite(trackDur) && trackDur > 0 ? trackDur : 0;
      const stored = snap.duration > 0 ? snap.duration : 0;
      // Prefer Telegram metadata over a shrunk progressive estimate left in the store.
      const fallback =
        meta > 0 && stored > 0 && stored + 1 < meta * 0.5
          ? meta
          : Math.max(stored, meta);
      return mediaDurationSec(audio, fallback);
    };
    const onTime = () => {
      const t = audio.currentTime || 0;
      if (Number.isFinite(t) && t > 0) lastGoodTimeRef.current = t;
      reportMusicTime(t, resolveDuration());
      reportBuffer();
    };
    const reportBuffer = () => {
      try {
        const ranges = audio.buffered;
        if (!ranges || ranges.length === 0) return;
        let end = 0;
        for (let i = 0; i < ranges.length; i += 1) {
          const rangeEnd = ranges.end(i);
          if (Number.isFinite(rangeEnd)) end = Math.max(end, rangeEnd);
        }
        if (!(end > 0)) return;
        const duration = resolveDuration();
        // Fully loaded / can play through — fill the download indicator.
        if (
          audio.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA &&
          duration > 0 &&
          end >= duration * 0.98
        ) {
          reportMusicBuffered(duration, duration);
          return;
        }
        reportMusicBuffered(end, duration);
      } catch {
        // ignore
      }
    };
    const onEnded = () => {
      handleMusicEnded();
    };
    const onSeeked = () => {
      const snap = getMusicPlayer();
      if (snap.seekTo == null) return;
      if (Math.abs((audio.currentTime || 0) - snap.seekTo) < 0.75) {
        consumeMusicSeek();
      }
    };
    const onPlaying = () => {
      if (!loadStartedAtRef.current) return;
      const snap = getMusicPlayer();
      const track = snap.tracks[snap.index] ?? null;
      if (!track) return;
      const key = musicTrackPlaybackKey(track);
      if (loadedKeyRef.current !== key || loadedIndexRef.current !== snap.index) return;
      logPageDisplay("music_playback_started", {
        key: loadedKeyRef.current,
        trackIndex: loadedIndexRef.current,
        elapsedMs: Date.now() - loadStartedAtRef.current,
        readyState: audio.readyState,
        networkState: audio.networkState,
        currentTime: audio.currentTime || 0,
        duration: resolveDuration(),
      });
      loadStartedAtRef.current = 0;
    };

    let lastSeekSeq = -1;
    const trackMatchesLoadedElement = (snap: ReturnType<typeof getMusicPlayer>): boolean => {
      const track = snap.tracks[snap.index] ?? null;
      if (!track) return false;
      const key = musicTrackPlaybackKey(track);
      return loadedKeyRef.current === key && loadedIndexRef.current === snap.index;
    };

    const tryPlay = () => {
      const snap = getMusicPlayer();
      if (!snap.playing || !snap.visible) return;
      if (!trackMatchesLoadedElement(snap)) return;
      const playResult = audio.play();
      if (playResult && typeof playResult.catch === "function") {
        playResult.catch((err: unknown) => {
          const name =
            err && typeof err === "object" && "name" in err ? String(err.name) : "";
          if (name === "AbortError" || name === "NotAllowedError") return;
          if (recoveringRef.current) return;
          setMusicPlaying(false);
        });
      }
    };

    const applyPlayback = () => {
      if (recoveringRef.current) return;
      const snap = getMusicPlayer();
      if (!trackMatchesLoadedElement(snap)) return;
      audio.playbackRate = snap.speed;
      audio.loop = snap.loopMode === "one";

      if (snap.seekTo != null) {
        const duration = resolveDuration();
        // While only a short prefix is buffered, do not clamp a start seek (0) or
        // metadata-backed scrub against the tiny seekable window.
        const target =
          snap.seekTo <= 0.05
            ? 0
            : duration > 0
              ? Math.min(snap.seekTo, duration)
              : snap.seekTo;
        const alreadyThere = Math.abs((audio.currentTime || 0) - target) < 0.35;
        if (alreadyThere) {
          consumeMusicSeek();
        } else if (lastSeekSeq !== snap.seekSeq || Math.abs((audio.currentTime || 0) - target) > 0.75) {
          lastSeekSeq = snap.seekSeq;
          applyCurrentTime(audio, target);
          if (Math.abs((audio.currentTime || 0) - target) < 0.35) {
            consumeMusicSeek();
          }
        }
      }

      if (!snap.visible || snap.tracks.length === 0) {
        audio.pause();
        return;
      }

      if (snap.playing) {
        tryPlay();
      } else if (!audio.paused) {
        audio.pause();
      }
    };

    const attachReadyOnce = (seq: number, onReady: () => void) => {
      const fire = () => {
        if (seq !== loadSeqRef.current) return;
        onReady();
      };
      audio.addEventListener("canplay", fire, { once: true });
      audio.addEventListener("loadeddata", fire, { once: true });
    };

    const recoverPlayback = async (code: number | null) => {
      const snap = getMusicPlayer();
      const track = snap.tracks[snap.index] ?? null;
      const key = loadedKeyRef.current;
      if (!track || !key || recoveringRef.current) return false;
      if (recoverAttemptsRef.current >= MAX_RECOVER_ATTEMPTS) return false;

      const attempt = ++recoverAttemptsRef.current;
      recoveringRef.current = true;
      // Skip a few frames past the bad packet; Chromium decode errors often stick on one frame.
      const resumeAt = Math.max(0, lastGoodTimeRef.current + 0.12);
      logPageDisplay("music_playback_recover", {
        key,
        attempt,
        code,
        resumeAt,
      });

      const seq = ++loadSeqRef.current;
      loadStartedAtRef.current = Date.now();
      const baseSrc = musicTrackPlaybackUrl(track);
      const bustSrc = withCacheBust(baseSrc, attempt);

      try {
        audio.pause();
        revokeBlobUrl();
        const useBlobRecover =
          attempt >= 2 && musicPlaybackNeedsAuthenticatedFetch(baseSrc);
        if (useBlobRecover) {
          const objectUrl = await resolveMusicPlaybackObjectUrl(bustSrc, `${key}:recover:${attempt}`);
          if (seq !== loadSeqRef.current) return false;
          setAudioCrossOriginForSrc(objectUrl);
          audio.src = objectUrl;
          blobUrlRef.current = objectUrl;
        } else {
          setAudioCrossOriginForSrc(bustSrc);
          audio.src = bustSrc;
        }
        audio.load();
        attachReadyOnce(seq, () => {
          logPageDisplay("music_track_canplay", {
            key,
            recovered: true,
            attempt,
            elapsedMs: Date.now() - loadStartedAtRef.current,
            readyState: audio.readyState,
          });
          seekMusicSeconds(resumeAt, true);
          applyCurrentTime(audio, resumeAt);
          recoveringRef.current = false;
          applyPlayback();
        });
        tryPlay();
        return true;
      } catch (err) {
        if (seq !== loadSeqRef.current) return false;
        logPageDisplay("music_playback_recover_failed", {
          key,
          attempt,
          message: err instanceof Error ? err.message : String(err),
        });
        recoveringRef.current = false;
        return false;
      }
    };

    const onError = () => {
      const code = audio.error?.code ?? null;
      const key = loadedKeyRef.current;
      logPageDisplay("music_playback_error", {
        key,
        code,
        message: audio.error?.message ?? null,
        currentTime: audio.currentTime || 0,
        lastGoodTime: lastGoodTimeRef.current,
        recoverAttempt: recoverAttemptsRef.current,
        elapsedMs: loadStartedAtRef.current
          ? Date.now() - loadStartedAtRef.current
          : null,
      });

      const snap = getMusicPlayer();
      const recoverable =
        (code === MEDIA_ERR_NETWORK ||
          code === MEDIA_ERR_DECODE ||
          code === MEDIA_ERR_SRC_NOT_SUPPORTED) &&
        snap.playing &&
        snap.visible &&
        Boolean(key) &&
        !recoveringRef.current &&
        recoverAttemptsRef.current < MAX_RECOVER_ATTEMPTS;

      if (recoverable) {
        void recoverPlayback(code).then((ok) => {
          if (!ok) {
            recoveringRef.current = false;
            setMusicPlaying(false);
          }
        });
        return;
      }

      recoveringRef.current = false;
      setMusicPlaying(false);
    };

    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("durationchange", onTime);
    audio.addEventListener("progress", reportBuffer);
    audio.addEventListener("loadedmetadata", reportBuffer);
    audio.addEventListener("loadeddata", reportBuffer);
    audio.addEventListener("canplay", reportBuffer);
    audio.addEventListener("canplaythrough", reportBuffer);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);
    audio.addEventListener("seeked", onSeeked);
    audio.addEventListener("playing", onPlaying);

    const apply = () => {
      const snap = getMusicPlayer();
      const track = snap.tracks[snap.index] ?? null;

      if (!snap.visible || !track) {
        if (loadedKeyRef.current) {
          clearAudioForTrackSwap();
          recoverAttemptsRef.current = 0;
          recoveringRef.current = false;
          lastGoodTimeRef.current = 0;
        }
        return;
      }

      const key = musicTrackPlaybackKey(track);
      if (loadedKeyRef.current !== key || loadedIndexRef.current !== snap.index) {
        loadTrack(snap, track);
        return;
      }

      if (!recoveringRef.current) applyPlayback();
    };

    const unsubscribe = subscribeMusicPlayer(apply);
    apply();

    return () => {
      cancelAnimationFrame(volumeRaf);
      unsubscribe();
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("durationchange", onTime);
      audio.removeEventListener("progress", reportBuffer);
      audio.removeEventListener("loadedmetadata", reportBuffer);
      audio.removeEventListener("loadeddata", reportBuffer);
      audio.removeEventListener("canplay", reportBuffer);
      audio.removeEventListener("canplaythrough", reportBuffer);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
      audio.removeEventListener("seeked", onSeeked);
      audio.removeEventListener("playing", onPlaying);
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      revokeBlobUrl();
      audioRef.current = null;
      loadedKeyRef.current = "";
      loadedIndexRef.current = -1;
      recoveringRef.current = false;
    };
  }, []);

  return null;
}
