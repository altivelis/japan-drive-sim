export interface DrivingInputState {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1 (left) .. +1 (right)
  handbrake: boolean;
  lookYawDelta: number;
}

export interface InputActionCallbacks {
  onToggleCamera?: () => void;
  onRespawn?: () => void;
  onToggleAutoDrive?: () => void;
  onToggleMap?: () => void;
  onTurnSignal?: (dir: 'left' | 'right') => void;
  onStepJump?: (delta: -1 | 1) => void;
}

export class InputManager {
  private keys = new Set<string>();
  private dragging = false;
  private lastPointerX = 0;
  public lookYawOffset = 0;
  private prevGamepadButtons: boolean[] = [];

  constructor(
    private readonly domElement: HTMLElement,
    private readonly callbacks: InputActionCallbacks,
  ) {
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
    domElement.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
  }

  private isTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
  }

  private handleKeyDown = (e: KeyboardEvent) => {
    if (this.isTypingTarget(e.target)) return;

    const code = e.code;
    if (
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight' ||
      code === 'Space'
    ) {
      e.preventDefault();
    }

    if (!this.keys.has(code)) {
      if (code === 'KeyC') this.callbacks.onToggleCamera?.();
      else if (code === 'KeyR') this.callbacks.onRespawn?.();
      else if (code === 'KeyP') this.callbacks.onToggleAutoDrive?.();
      else if (code === 'KeyM') this.callbacks.onToggleMap?.();
      else if (code === 'KeyQ') this.callbacks.onTurnSignal?.('left');
      else if (code === 'KeyE') this.callbacks.onTurnSignal?.('right');
      else if (code === 'BracketRight') this.callbacks.onStepJump?.(1);
      else if (code === 'BracketLeft') this.callbacks.onStepJump?.(-1);
    }

    this.keys.add(code);
  };

  private handleKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private handleBlur = () => {
    this.keys.clear();
    this.dragging = false;
  };

  private handlePointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    this.dragging = true;
    this.lastPointerX = e.clientX;
  };

  private handlePointerMove = (e: PointerEvent) => {
    if (!this.dragging) return;
    const dx = e.clientX - this.lastPointerX;
    this.lastPointerX = e.clientX;
    this.lookYawOffset = Math.max(-1.45, Math.min(1.45, this.lookYawOffset - dx * 0.0055));
  };

  private handlePointerUp = () => {
    this.dragging = false;
  };

  poll(dt: number): DrivingInputState {
    let throttle = 0;
    let brake = 0;
    let steer = 0;
    let handbrake = false;

    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) throttle = 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) brake = 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) steer -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) steer += 1;
    if (this.keys.has('Space')) handbrake = true;

    // Gamepad API polling (analog steering / gas / brake)
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = pads.find((p): p is Gamepad => Boolean(p && p.connected));
    if (pad) {
      const lx = pad.axes[0] ?? 0;
      if (Math.abs(lx) > 0.08) steer = Math.max(-1, Math.min(1, lx));
      const rx = pad.axes[2] ?? 0;
      if (Math.abs(rx) > 0.15) {
        this.lookYawOffset = Math.max(-1.45, Math.min(1.45, -rx * 1.1));
      }
      const rt = pad.buttons[7]?.value ?? 0;
      const lt = pad.buttons[6]?.value ?? 0;
      if (rt > 0.05) throttle = Math.max(throttle, rt);
      if (lt > 0.05) brake = Math.max(brake, lt);
      if (pad.buttons[1]?.pressed) handbrake = true;

      const pressed = (idx: number) =>
        Boolean(pad.buttons[idx]?.pressed) && !this.prevGamepadButtons[idx];
      if (pressed(3)) this.callbacks.onToggleCamera?.();
      if (pressed(9)) this.callbacks.onToggleAutoDrive?.();
      if (pressed(8)) this.callbacks.onRespawn?.();
      if (pressed(4)) this.callbacks.onTurnSignal?.('left');
      if (pressed(5)) this.callbacks.onTurnSignal?.('right');
      this.prevGamepadButtons = pad.buttons.map((b) => b.pressed);
    }

    // Spring-center glance camera when not dragging
    if (!this.dragging) {
      this.lookYawOffset *= Math.exp(-5.5 * dt);
      if (Math.abs(this.lookYawOffset) < 0.002) this.lookYawOffset = 0;
    }

    return {
      throttle,
      brake,
      steer,
      handbrake,
      lookYawDelta: this.lookYawOffset,
    };
  }

  dispose(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleBlur);
    this.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
  }
}
