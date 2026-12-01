/**
 * Japanese Car-Navi Voice Guidance powered by Web Speech API (speechSynthesis).
 */
export class VoiceGuide {
  public enabled = true;
  private spokenKeys = new Set<string>();

  reset(): void {
    this.spokenKeys.clear();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  speakOnce(dedupeKey: string, textJa: string): void {
    if (!this.enabled) return;
    if (this.spokenKeys.has(dedupeKey)) return;
    this.spokenKeys.add(dedupeKey);
    this.speak(textJa);
  }

  speak(textJa: string): void {
    if (!this.enabled) return;
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(textJa);
      utter.lang = 'ja-JP';
      utter.rate = 1.08;
      utter.pitch = 1.0;
      utter.volume = 0.9;
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore synthesis errors in headless/restricted browsers
    }
  }
}
