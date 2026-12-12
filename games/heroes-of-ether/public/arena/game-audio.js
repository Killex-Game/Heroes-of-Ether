/* Музыка лобби и звуки арены с раздельными настройками. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.KillexAudio = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  "use strict";
  const volumeLevel = value => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
  const audioHidden = doc => Boolean(doc.hidden || doc.defaultView?.KillexPlatformSession?.viewHidden?.());
  const TRACKS = Object.freeze({
    defeat: { file: "world/arenas/audio/defeat-v1.wav", volume: 0.65, cooldown: 800, voices: 1 },
    merge: { file: "world/arenas/audio/merge-v1.wav", volume: 0.48, cooldown: 160, voices: 2 },
    mine: { file: "boosters/mine/audio/mine-v1.wav", volume: 0.6, cooldown: 100, voices: 2 },
    tap: { file: "gameplay/audio/ether-tap-v1.wav", volume: 0.38, cooldown: 38, voices: 3 },
    quests: { file: "quests/audio/quests-selected-v1.wav", volume: 0.8, cooldown: 180, voices: 1 },
    shop: { file: "shop/audio/shop-selected-v1.wav", volume: 0.7, cooldown: 250, voices: 1 },
    clan: { file: "clans/audio/clan-selected-v1.wav", volume: 0.7, cooldown: 350, voices: 1 },
    wardrobe: { file: "profile/audio/wardrobe-selected-v1.wav", volume: 0.6, cooldown: 250, voices: 1 },
    // The WAV has a silent tail for WebKit; bound overlapping ticks during fast rotation.
    roulette: { file: "roulette/audio/roulette-tick-selected-v1.wav", volume: 0.55, cooldown: 80, voices: 4 },
    shield: { file: "gameplay/audio/shield-selected-v1.wav", volume: 0.5, cooldown: 180, voices: 2 },
    title: { file: "profile/audio/title-selected-v1.wav", volume: 0.65, cooldown: 500, voices: 1 },
  });

  class Player {
    constructor({
      enabled = true,
      volume = 1,
      document = globalThis.document,
      Audio = globalThis.Audio,
      now = () => performance.now(),
    } = {}) {
      Object.assign(this, { enabled, document, Audio, now });
      this.volume = volumeLevel(volume);
      this.voices = new Map();
      this.last = new Map();
      this.unlocked = false;
      this.generation = 0;
      this.onGesture = (event) => {
        if (!event.isTrusted) return;
        this.unlock();
        if (event.target?.closest?.("#rouletteButton, #rouletteDialog")) this.prepareTrack("roulette");
      };
      // Capture dynamic controls before their handlers remove or disable them.
      // Give a control's own cue priority, even when it stops propagation.
      this.onButtonClick = (event) => {
        if (!event.isTrusted || !this.enabled || !this.volume || audioHidden(document)) return;
        const button = event.target?.closest?.(
          "button, input[type=button], input[type=submit], input[type=reset], [role=button], [role=tab], [role=switch]",
        );
        if (!button || button.closest(":disabled, [aria-disabled=true], [inert]")) return;
        this.unlock();
        this.pendingTap = event;
        setTimeout(() => this.finishButtonClick(event), 0);
      };
      this.finishButtonClick = (event) => {
        if (this.pendingTap !== event) return;
        this.pendingTap = null;
        this.play("tap");
      };
      document.addEventListener("click", this.onButtonClick, true);
      document.addEventListener("click", this.finishButtonClick);
      this.onVisibility = () => {
        if (audioHidden(document)) this.stop();
      };
      document.addEventListener("pointerdown", this.onGesture, { capture: true });
      document.addEventListener("keydown", this.onGesture, { capture: true });
      document.addEventListener("visibilitychange", this.onVisibility);
      document.addEventListener("killex:platform-visibility", this.onVisibility);
    }
    unlock() {
      if (this.unlocked || !this.enabled || !this.volume || !this.Audio) return;
      this.unlocked = true;
    }
    prepareArena({ boss = false } = {}) {
      for (const id of ["defeat", "merge", "shield"]) this.prepareTrack(id);
      if (!boss) this.prepareTrack("mine");
    }
    prepareTrack(id, warm = true) {
      const track = TRACKS[id];
      if (!track || audioHidden(this.document) || !this.unlocked || !this.enabled || !this.volume || this.voices.has(id)) return;
      const voices = Array.from({ length: track.voices }, (_, index) => {
        const audio = new this.Audio("/assets/" + track.file);
        // Overlapping effects need a second voice only while the first is playing.
        const prime = warm && (index === 0 || id === "roulette");
        audio.preload = prime ? "auto" : "none";
        audio.muted = true;
        const voice = { audio, serial: 0, busy: false };
        audio.addEventListener("ended", () => {
          voice.busy = false;
        });
        audio.addEventListener("error", () => {
          voice.busy = false;
        });
        if (!prime) return voice;
        try {
          Promise.resolve(audio.play())
            .then(() => {
              if (voice.serial === 0) {
                audio.pause();
                audio.currentTime = 0;
              }
            })
            .catch(() => {});
        } catch (_) {}
        return voice;
      });
      this.voices.set(id, voices);
    }
    play(id, gain = 1, rate = 1) {
      if (this.pendingTap && ["quests", "shop", "clan", "wardrobe", "title", "roulette"].includes(id))
        this.pendingTap = null;
      const track = TRACKS[id],
        now = this.now();
      if (
        !track ||
        !this.enabled ||
        !this.volume ||
        !this.unlocked ||
        audioHidden(this.document) ||
        !Number.isFinite(gain) ||
        gain <= 0 ||
        !Number.isFinite(rate) || rate < .5 || rate > 4 ||
        now - (this.last.get(id) ?? -Infinity) < track.cooldown / rate
      )
        return false;
      this.prepareTrack(id, false);
      const voice = this.voices.get(id)?.find((v) => !v.busy && !(v.retried && v.audio.error));
      if (!voice) return false;
      this.last.set(id, now);
      voice.busy = true;
      const serial = ++voice.serial,
        generation = this.generation;
      const audio = voice.audio;
      try {
        audio.pause();
        // Retry a failed media cache entry only when another real effect needs it.
        // Never schedule a timer or replay the missed event.
        if (audio.error) {
          voice.retried = true;
          audio.src = "/assets/" + track.file + "?retry=1";
        }
        audio.currentTime = 0;
        audio.playbackRate = rate;
        audio.preservesPitch = rate === 1;
        voice.gain = track.volume * Math.min(1, gain);
        audio.volume = voice.gain * this.volume;
        audio.muted = false;
        Promise.resolve(audio.play())
          .then(() => {
            if (voice.serial !== serial) return;
            // Never replay stale effects after a slow load, tab return or preference change.
            if (
              generation !== this.generation ||
              !this.enabled ||
              audioHidden(this.document) ||
              this.now() - now > 700
            ) {
              audio.pause();
              voice.busy = false;
            }
          })
          .catch(() => {
            if (voice.serial === serial) voice.busy = false;
          });
        return true;
      } catch (_) {
        voice.busy = false;
        return false;
      }
    }
    setEnabled(enabled) {
      this.enabled = enabled === true;
      if (!this.enabled) this.stop();
      else this.unlock();
    }
    setVolume(volume) {
      this.volume = volumeLevel(volume);
      if (!this.volume) this.stop();
      else {
        for (const voices of this.voices.values())
          for (const voice of voices)
            if (voice.busy) voice.audio.volume = voice.gain * this.volume;
        this.unlock();
      }
    }
    stop() {
      this.pendingTap = null;
      this.generation++;
      for (const voices of this.voices.values())
        for (const voice of voices) {
          voice.serial++;
          voice.busy = false;
          voice.audio.pause();
        }
    }
    stopTrack(id) {
      for (const voice of this.voices.get(id) || []) {
        voice.serial++; voice.busy = false; voice.audio.pause();
      }
    }
    destroy() {
      this.stop();
      this.document.removeEventListener("click", this.onButtonClick, true);
      this.document.removeEventListener("click", this.finishButtonClick);
      this.document.removeEventListener("pointerdown", this.onGesture, { capture: true });
      this.document.removeEventListener("keydown", this.onGesture, { capture: true });
      this.document.removeEventListener("visibilitychange", this.onVisibility);
      this.document.removeEventListener("killex:platform-visibility", this.onVisibility);
      for (const voices of this.voices.values())
        for (const { audio } of voices) {
          audio.removeAttribute("src");
          audio.load();
        }
      this.voices.clear();
    }
  }

  class LobbyMusic {
    constructor({ enabled = true, volume = 1, document = globalThis.document, Audio = globalThis.Audio } = {}) {
      Object.assign(this, { enabled, document, active: false, unlocked: false, scene: "lobby" });
      this.volume = volumeLevel(volume);
      this.winter = false;
      this.track = this.sceneTrack();
      this.musicMirror = ["https://heroesether.ru", "https://195.208.123.221"].includes(document.location?.origin)
        ? "https://170.168.91.254/32c6b956" : "";
      this.audio = Audio ? new Audio(this.musicMirror + this.track) : null;
      if (this.audio) {
        this.audio.loop = true;
        this.audio.volume = 0.32 * this.volume;
        this.audio.preload = "metadata";
        // WebKit может поставить MP3 на паузу при внутренней перемотке повтора.
        this.onLoopSeek = () => {
          if (this.audio.currentTime < 0.1) this.sync();
        };
        this.audio.addEventListener("seeked", this.onLoopSeek);
        this.onMirrorError = () => {
          if (this.audio.error) this.useLocalMusic();
        };
        this.cancelMirrorTimeout = () => {
          clearTimeout(this.mirrorTimer);
          this.mirrorTimer = undefined;
        };
        this.watchMirror = () => {
          if (!this.musicMirror || !this.shouldPlay() || this.audio.readyState >= 3 || this.mirrorTimer !== undefined) return;
          this.mirrorTimer = setTimeout(() => {
            this.mirrorTimer = undefined;
            if (this.shouldPlay() && this.audio.readyState < 3) this.useLocalMusic();
          }, 4000);
        };
        this.audio.addEventListener("error", this.onMirrorError);
        this.audio.addEventListener("waiting", this.watchMirror);
        this.audio.addEventListener("playing", this.cancelMirrorTimeout);
      }
      this.onGesture = (event) => {
        if (!event.isTrusted) return;
        this.unlocked = true;
        this.sync();
      };
      this.onVisibility = () => this.sync();
      document.addEventListener("pointerdown", this.onGesture, { capture: true });
      document.addEventListener("click", this.onGesture, { capture: true });
      document.addEventListener("keydown", this.onGesture, { capture: true });
      document.addEventListener("visibilitychange", this.onVisibility);
      document.addEventListener("killex:platform-visibility", this.onVisibility);
    }
    shouldPlay() {
      return this.active && this.enabled && this.volume > 0 && (this.unlocked || this.scene !== "lobby") && !audioHidden(this.document);
    }
    useLocalMusic() {
      if (!this.musicMirror) return;
      this.musicMirror = "";
      this.cancelMirrorTimeout();
      const position = this.audio.currentTime;
      this.audio.pause();
      this.audio.src = this.track;
      if (Number.isFinite(position) && position > 0) this.audio.currentTime = position;
      this.sync();
    }
    sync() {
      if (!this.audio) return;
      if (!this.shouldPlay()) {
        this.cancelMirrorTimeout();
        this.audio.pause();
        return;
      }
      this.watchMirror();
      if (!this.audio.paused) return;
      try {
        Promise.resolve(this.audio.play())
          .then(() => {
            if (!this.shouldPlay()) this.audio.pause();
          })
          .catch(() => {}); // Браузер может потребовать новый пользовательский жест.
      } catch (_) {}
    }
    sceneTrack() {
      if (this.scene === "arena") return "/assets/world/arenas/audio/ether-song-revision-v1.mp3";
      if (this.scene === "cosmos") return "/assets/world/lobby/music/ether-rebirth-title-v1.mp3";
      return this.winter ? "/assets/world/lobby/music/ether-winter-tale-v1.mp3" : "/assets/world/lobby/music/tavern-circle-v1.mp3";
    }
    selectTrack() {
      const track = this.sceneTrack();
      if (this.active && this.track !== track && this.audio) {
        this.cancelMirrorTimeout();
        this.track = track;
        this.audio.pause();
        this.audio.src = this.musicMirror + track;
      }
    }
    setWinter(active) {
      if (this.winter === active) return;
      this.winter = active;
      if (this.active && this.scene === "lobby") {
        this.selectTrack();
        this.sync();
      }
    }
    setActive(active, scene = "lobby") {
      // Older cached clients used a boolean for the title scene.
      if (typeof scene === "boolean") scene = scene ? "cosmos" : "lobby";
      if (this.active === active && (!active || this.scene === scene)) return;
      this.active = active;
      this.scene = scene;
      this.selectTrack();
      this.sync();
    }
    setEnabled(enabled) {
      this.enabled = enabled === true;
      this.sync();
    }
    setVolume(volume) {
      this.volume = volumeLevel(volume);
      if (this.audio) this.audio.volume = 0.32 * this.volume;
      this.sync();
    }
    destroy() {
      this.setActive(false);
      this.document.removeEventListener("pointerdown", this.onGesture, { capture: true });
      this.document.removeEventListener("click", this.onGesture, { capture: true });
      this.document.removeEventListener("keydown", this.onGesture, { capture: true });
      this.document.removeEventListener("visibilitychange", this.onVisibility);
      this.document.removeEventListener("killex:platform-visibility", this.onVisibility);
      if (this.audio) {
        this.cancelMirrorTimeout();
        this.audio.removeEventListener("error", this.onMirrorError);
        this.audio.removeEventListener("waiting", this.watchMirror);
        this.audio.removeEventListener("playing", this.cancelMirrorTimeout);
        this.audio.removeEventListener("seeked", this.onLoopSeek);
        this.audio.removeAttribute("src");
        this.audio.load();
      }
    }
  }

  class ArenaEvents {
    constructor(play) {
      this.play = play;
      this.reset();
    }
    reset() {
      this.previous = null;
      this.seen = new Set();
      this.lifeResults = new Set();
    }
    remember(set, id) {
      if (set.has(id)) return false;
      set.add(id);
      if (set.size > 256) set.delete(set.values().next().value);
      return true;
    }
    lifeEnded(result) {
      if (typeof result?.id !== "string" || !this.remember(this.lifeResults, result.id)) return;
      if (result.reason === "absorbed" || result.reason === "burned") this.play("defeat");
    }
    state(message, myId) {
      const me = message.players?.find((p) => p.id === myId);
      const old = this.previous;
      const sameLife = me && old && me.id === old.id && me.spawnSerial === old.spawnSerial;
      const parts = me?.parts || [];
      if (
        sameLife &&
        parts.some((part) => old.parts.has(part.id) && part.mergeVersion > old.parts.get(part.id))
      )
        this.play("merge");
      this.previous = me
        ? {
            id: me.id,
            spawnSerial: me.spawnSerial,
            parts: new Map(parts.map((p) => [p.id, p.mergeVersion || 0])),
          }
        : null;
      for (const event of message.audioEvents || []) {
        if (
          !["mine", "shield"].includes(event?.type) ||
          typeof event.id !== "string" ||
          !Number.isFinite(event.x) ||
          !Number.isFinite(event.y) ||
          !this.remember(this.seen, event.id)
        )
          continue;
        // First snapshot establishes a baseline; entering an arena doesn't replay old explosions.
        if (!sameLife) continue;
        // Shield feedback belongs only to the protected player, never nearby observers.
        if (event.type === "shield") {
          if (event.targetId === myId) this.play("shield", 1);
          continue;
        }
        const distance = Math.min(
          ...parts.map((p) => Math.max(0, Math.hypot(p.x - event.x, p.y - event.y) - p.radius)),
        );
        const gain = event.targetId === myId ? 1 : Math.max(0, 1 - distance / 900) ** 2;
        if (gain > 0.03) this.play(event.type, gain);
      }
    }
  }
  // The easing belongs to the animation itself: clicks follow actual sector crossings.
  // At low frame rates, never replay a backlog of ticks or keep ticking after closing.
  function followRoulette(
    animation,
    degrees,
    sectors,
    play,
    {
      request = globalThis.requestAnimationFrame,
      cancel = globalThis.cancelAnimationFrame,
      document = globalThis.document,
    } = {},
  ) {
    let frame,
      stopped = false,
      previous = 0;
    function sample() {
      if (stopped || animation.playState !== "running") return;
      const progress = animation.effect.getComputedTiming().progress;
      const sector = Math.floor(((progress || 0) * degrees * sectors) / 360 + 0.5);
      if (sector > previous && !audioHidden(document)) play("roulette");
      previous = sector;
      frame = request(sample);
    }
    frame = request(sample);
    return () => {
      stopped = true;
      cancel(frame);
    };
  }
  return { audioHidden, Player, LobbyMusic, ArenaEvents, TRACKS, followRoulette };
});
