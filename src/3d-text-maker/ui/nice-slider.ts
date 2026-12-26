import { clamp } from '../model';

export interface NiceSliderOptions {
  min: number;
  max: number;
  step?: number;
  value: number;
  digits?: number;
  ariaLabel: string;
  trackBackground?: string;
  trackColor?: string;
  onInput: (value: number) => void;
  onCommit?: () => void;
}

/**
 * Custom slider matching the HSV picker controls: a visual track with a marker
 * and a numeric stepper with +/- buttons.
 */
export class NiceSlider {
  readonly element: HTMLDivElement;
  private readonly track: HTMLDivElement;
  private readonly marker: HTMLSpanElement;
  private readonly range: HTMLInputElement;
  private readonly numberInput: HTMLInputElement;
  private readonly min: number;
  private readonly max: number;
  private readonly step: number;
  private readonly digits: number;
  private value: number;
  private readonly onInput: (value: number) => void;
  private readonly onCommit: (() => void) | undefined;

  constructor(options: NiceSliderOptions) {
    this.min = options.min;
    this.max = options.max;
    this.step = options.step ?? 1;
    this.digits =
      options.digits ??
      (Number.isInteger(this.step) ? 0 : Math.min(4, Math.ceil(-Math.log10(this.step))));
    this.value = clamp(options.value, this.min, this.max);
    this.onInput = options.onInput;
    this.onCommit = options.onCommit;

    this.element = document.createElement('div');
    this.element.className = 'field-control nice-slider-row';

    this.track = document.createElement('div');
    this.track.className = 'hsv-track nice-slider-track';
    if (options.trackColor) this.track.style.backgroundColor = options.trackColor;
    if (options.trackBackground) this.track.style.backgroundImage = options.trackBackground;

    this.marker = document.createElement('span');
    this.marker.className = 'hsv-marker';
    this.marker.setAttribute('aria-hidden', 'true');

    this.range = document.createElement('input');
    this.range.type = 'range';
    this.range.className = 'hsv-range';
    this.range.min = String(this.min);
    this.range.max = String(this.max);
    this.range.step = String(this.step);
    this.range.setAttribute('aria-label', options.ariaLabel);

    this.track.append(this.marker, this.range);

    const stepper = document.createElement('div');
    stepper.className = 'hsv-stepper';

    this.numberInput = document.createElement('input');
    this.numberInput.type = 'number';
    this.numberInput.className = 'hsv-number';
    this.numberInput.min = String(this.min);
    this.numberInput.max = String(this.max);
    this.numberInput.step = String(this.step);
    this.numberInput.setAttribute('aria-label', `${options.ariaLabel} value`);

    const minusBtn = document.createElement('button');
    minusBtn.type = 'button';
    minusBtn.className = 'hsv-step-btn';
    minusBtn.textContent = '−';
    minusBtn.title = `Decrease ${options.ariaLabel.toLowerCase()}`;
    minusBtn.setAttribute('aria-label', `Decrease ${options.ariaLabel.toLowerCase()}`);

    const plusBtn = document.createElement('button');
    plusBtn.type = 'button';
    plusBtn.className = 'hsv-step-btn';
    plusBtn.textContent = '+';
    plusBtn.title = `Increase ${options.ariaLabel.toLowerCase()}`;
    plusBtn.setAttribute('aria-label', `Increase ${options.ariaLabel.toLowerCase()}`);

    stepper.append(this.numberInput, minusBtn, plusBtn);
    this.element.append(this.track, stepper);

    this.range.addEventListener('input', () => {
      const value = Number(this.range.value);
      if (Number.isFinite(value)) this.applyValue(value, true);
    });
    this.range.addEventListener('change', () => {
      this.syncUI();
      this.onCommit?.();
    });
    this.numberInput.addEventListener('input', () => {
      if (this.numberInput.value.trim() === '') return;
      const value = Number(this.numberInput.value);
      if (!Number.isFinite(value)) return;
      this.applyValue(value, true);
    });
    this.numberInput.addEventListener('change', () => {
      this.syncUI();
      this.onCommit?.();
    });
    minusBtn.addEventListener('click', () => {
      this.applyValue(this.clampValue(this.value - this.step), true);
      this.onCommit?.();
    });
    plusBtn.addEventListener('click', () => {
      this.applyValue(this.clampValue(this.value + this.step), true);
      this.onCommit?.();
    });

    this.syncUI();
  }

  private clampValue(value: number): number {
    const clamped = clamp(value, this.min, this.max);
    const rounded = Math.round(clamped / this.step) * this.step;
    return clamp(Number(rounded.toFixed(Math.max(this.digits, 4))), this.min, this.max);
  }

  private formatValue(value: number): string {
    const fixed = value.toFixed(this.digits);
    return this.digits > 0 ? fixed.replace(/\.?0+$/, '') || '0' : fixed;
  }

  private syncUI(): void {
    const formatted = this.formatValue(this.value);
    this.range.value = String(this.value);
    if (document.activeElement !== this.numberInput) this.numberInput.value = formatted;
    const span = this.max - this.min;
    const pct = span > 1e-9 ? ((this.value - this.min) / span) * 100 : 0;
    this.marker.style.setProperty('--hsv-pos', `${clamp(pct, 0, 100)}%`);
  }

  private applyValue(value: number, emit: boolean): void {
    const next = this.clampValue(value);
    this.value = next;
    this.syncUI();
    if (document.activeElement === this.numberInput) {
      this.numberInput.value = this.formatValue(next);
    }
    if (emit) this.onInput(next);
  }
}
