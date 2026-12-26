import type { HSVColor } from '../model';
import { clamp, hsvToRgb, hsvToCss, rgbToHsv } from '../model';

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (v: number): string => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const digits = m[1];
  return [
    parseInt(digits.slice(0, 2), 16),
    parseInt(digits.slice(2, 4), 16),
    parseInt(digits.slice(4, 6), 16),
  ];
}

type Channel = 'h' | 's' | 'v' | 'a';

interface ChannelDef {
  channel: Channel;
  label: string;
  max: number;
  title: string;
}

interface SliderControl {
  range: HTMLInputElement;
  track: HTMLDivElement;
  marker: HTMLSpanElement;
  numberInput: HTMLInputElement;
}

const CHANNELS: ChannelDef[] = [
  { channel: 'h', label: 'H', max: 360, title: 'Hue' },
  { channel: 's', label: 'S', max: 100, title: 'Saturation' },
  { channel: 'v', label: 'V', max: 100, title: 'Value' },
  { channel: 'a', label: 'A', max: 100, title: 'Alpha' },
];

const CHECKER_LAYERS =
  'linear-gradient(45deg, #9aa1a9 25%, transparent 25%, transparent 75%, #9aa1a9 75%), ' +
  'linear-gradient(-45deg, #9aa1a9 25%, transparent 25%, transparent 75%, #9aa1a9 75%)';

export interface HsvPickerOptions {
  onChange?: (color: HSVColor) => void;
  onCommit?: () => void;
  disabled?: boolean;
}

export class HsvPicker {
  private root: HTMLDivElement;
  private controls = new Map<Channel, SliderControl>();
  private hexInput: HTMLInputElement;
  private preview: HTMLDivElement;
  private color: HSVColor = { h: 0, s: 0, v: 1, a: 1 };
  private onChange: ((color: HSVColor) => void) | null = null;
  private onCommit: (() => void) | null = null;
  private disabled = false;
  private activeChannel: Channel | null = null;

  constructor() {
    this.root = document.createElement('div');
    this.root.className = 'hsv-picker';

    const sliders = document.createElement('div');
    sliders.className = 'hsv-sliders';

    for (const def of CHANNELS) {
      const row = document.createElement('div');
      row.className = 'hsv-slider-row';
      row.dataset.channel = def.channel;

      const label = document.createElement('span');
      label.className = 'hsv-channel-label';
      label.textContent = `${def.label}:`;
      label.title = def.title;

      const track = document.createElement('div');
      track.className = `hsv-track hsv-track-${def.channel}`;

      const marker = document.createElement('span');
      marker.className = 'hsv-marker';
      marker.setAttribute('aria-hidden', 'true');

      const range = document.createElement('input');
      range.type = 'range';
      range.className = 'hsv-range';
      range.min = '0';
      range.max = String(def.max);
      range.step = '1';
      range.setAttribute('aria-label', def.title);

      track.append(marker, range);

      const stepper = document.createElement('div');
      stepper.className = 'hsv-stepper';
      const numberInput = document.createElement('input');
      numberInput.type = 'number';
      numberInput.className = 'hsv-number';
      numberInput.min = '0';
      numberInput.max = String(def.max);
      numberInput.step = '1';
      numberInput.setAttribute('aria-label', `${def.title} value`);
      const minusBtn = document.createElement('button');
      minusBtn.type = 'button';
      minusBtn.className = 'hsv-step-btn';
      minusBtn.textContent = '−';
      minusBtn.title = `Decrease ${def.title.toLowerCase()}`;
      minusBtn.setAttribute('aria-label', `Decrease ${def.title.toLowerCase()}`);
      const plusBtn = document.createElement('button');
      plusBtn.type = 'button';
      plusBtn.className = 'hsv-step-btn';
      plusBtn.textContent = '+';
      plusBtn.title = `Increase ${def.title.toLowerCase()}`;
      plusBtn.setAttribute('aria-label', `Increase ${def.title.toLowerCase()}`);
      stepper.append(numberInput, minusBtn, plusBtn);

      row.append(label, track, stepper);
      sliders.append(row);

      const readChannel = (): number => {
        if (def.channel === 'h') return this.color.h;
        if (def.channel === 's') return this.color.s * 100;
        if (def.channel === 'v') return this.color.v * 100;
        return this.color.a * 100;
      };

      const setChannel = (raw: number, freezeTrack: boolean): void => {
        if (this.disabled) return;
        const v = clamp(raw, 0, def.max);
        this.activeChannel = freezeTrack ? def.channel : null;
        if (def.channel === 'h') this.setColor({ ...this.color, h: v }, true);
        else if (def.channel === 's') this.setColor({ ...this.color, s: v / 100 }, true);
        else if (def.channel === 'v') this.setColor({ ...this.color, v: v / 100 }, true);
        else this.setColor({ ...this.color, a: v / 100 }, true);
      };

      const clearActive = (): void => {
        if (this.activeChannel === null) return;
        this.activeChannel = null;
        this.updateTracks();
      };

      range.addEventListener('input', () => {
        const val = Number(range.value);
        if (Number.isFinite(val)) setChannel(val, true);
      });
      range.addEventListener('change', () => {
        clearActive();
        this.onCommit?.();
      });
      range.addEventListener('pointerup', clearActive);
      range.addEventListener('pointercancel', clearActive);
      range.addEventListener('keyup', clearActive);
      range.addEventListener('blur', clearActive);
      numberInput.addEventListener('input', () => {
        if (numberInput.value.trim() === '') return;
        const val = Number(numberInput.value);
        if (!Number.isFinite(val)) return;
        setChannel(val, true);
      });
      numberInput.addEventListener('change', () => {
        clearActive();
        this.updateUI();
        this.onCommit?.();
      });
      numberInput.addEventListener('blur', () => {
        clearActive();
        this.updateUI();
      });
      minusBtn.addEventListener('click', () => {
        setChannel(readChannel() - 1, false);
        this.onCommit?.();
      });
      plusBtn.addEventListener('click', () => {
        setChannel(readChannel() + 1, false);
        this.onCommit?.();
      });

      this.controls.set(def.channel, { range, track, marker, numberInput });
    }

    const hexRow = document.createElement('div');
    hexRow.className = 'hsv-row';
    const hexLabel = document.createElement('span');
    hexLabel.textContent = 'Hex';
    this.hexInput = document.createElement('input');
    this.hexInput.type = 'text';
    this.hexInput.className = 'hsv-hex';
    this.hexInput.spellcheck = false;
    this.preview = document.createElement('div');
    this.preview.className = 'hsv-preview';
    hexRow.append(hexLabel, this.hexInput, this.preview);

    const hint = document.createElement('div');
    hint.className = 'hsv-hint';
    hint.textContent = 'Drag the color bars, type a value, or use − / +.';

    this.root.append(sliders, hexRow, hint);

    this.hexInput.addEventListener('change', () => {
      if (this.disabled) return;
      const rgb = hexToRgb(this.hexInput.value);
      if (!rgb) {
        this.updateUI();
        return;
      }
      this.activeChannel = null;
      const hsv = rgbToHsv(rgb[0], rgb[1], rgb[2], this.color.a);
      this.setColor(hsv, true);
      this.onCommit?.();
    });
    this.hexInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        this.hexInput.blur();
      }
    });
  }

  mount(parent: HTMLElement, initial: HSVColor, options: HsvPickerOptions = {}): this {
    this.color = { ...initial };
    this.onChange = options.onChange ?? null;
    this.onCommit = options.onCommit ?? null;
    this.disabled = options.disabled === true;
    this.activeChannel = null;
    this.root.classList.toggle('disabled', this.disabled);
    for (const control of this.controls.values()) {
      control.range.disabled = this.disabled;
      control.numberInput.disabled = this.disabled;
      control.range.closest('.hsv-slider-row')
        ?.querySelectorAll<HTMLButtonElement>('.hsv-step-btn')
        .forEach((btn) => {
          btn.disabled = this.disabled;
        });
    }
    this.hexInput.disabled = this.disabled;
    parent.append(this.root);
    this.updateUI();
    return this;
  }

  private updateTracks(): void {
    const [r, g, b] = hsvToRgb(this.color);
    const hue = this.controls.get('h');
    const sat = this.controls.get('s');
    const val = this.controls.get('v');
    const alpha = this.controls.get('a');

    // The slider currently being dragged keeps its gradient stable while the
    // other channel previews follow the new color live.
    if (hue && this.activeChannel !== 'h') {
      hue.track.style.backgroundImage =
        'linear-gradient(to right, hsl(0, 100%, 50%), hsl(60, 100%, 50%), hsl(120, 100%, 50%), hsl(180, 100%, 50%), hsl(240, 100%, 50%), hsl(300, 100%, 50%), hsl(360, 100%, 50%))';
    }
    if (sat && this.activeChannel !== 's') {
      const grey = Math.round(hsvToRgb({ h: this.color.h, s: 0, v: this.color.v })[0]);
      sat.track.style.backgroundImage = `linear-gradient(to right, rgb(${grey}, ${grey}, ${grey}), rgb(${r}, ${g}, ${b}))`;
    }
    if (val && this.activeChannel !== 'v') {
      val.track.style.backgroundImage = `linear-gradient(to right, rgb(0, 0, 0), rgb(${r}, ${g}, ${b}))`;
    }
    if (alpha && this.activeChannel !== 'a') {
      alpha.track.style.backgroundImage =
        `linear-gradient(to right, rgba(${r}, ${g}, ${b}, 0), rgba(${r}, ${g}, ${b}, 1)), ${CHECKER_LAYERS}`;
      alpha.track.style.backgroundSize = '100% 100%, 10px 10px, 10px 10px';
      alpha.track.style.backgroundPosition = '0 0, 0 0, 5px 5px';
      alpha.track.style.backgroundColor = '#6f767e';
    }
  }

  private updateUI(): void {
    const hsv = this.color;
    const values: Record<Channel, { value: number; max: number; pct: number }> = {
      h: { value: hsv.h, max: 360, pct: (hsv.h / 360) * 100 },
      s: { value: hsv.s * 100, max: 100, pct: hsv.s * 100 },
      v: { value: hsv.v * 100, max: 100, pct: hsv.v * 100 },
      a: { value: hsv.a * 100, max: 100, pct: hsv.a * 100 },
    };
    for (const [channel, control] of this.controls) {
      const data = values[channel];
      const rounded = Math.round(data.value);
      control.range.value = String(rounded);
      control.numberInput.value = String(rounded);
      control.marker.style.setProperty('--hsv-pos', `${clamp(data.pct, 0, 100)}%`);
    }
    this.updateTracks();

    const [r, g, b] = hsvToRgb(this.color);
    this.hexInput.value = rgbToHex(r, g, b);
    this.preview.style.setProperty('--hsv-color', hsvToCss(this.color));
  }

  private setColor(color: HSVColor, notify: boolean): void {
    this.color = {
      h: ((color.h % 360) + 360) % 360,
      s: clamp(color.s, 0, 1),
      v: clamp(color.v, 0, 1),
      a: clamp(color.a, 0, 1),
    };
    this.updateUI();
    if (notify && this.onChange) this.onChange({ ...this.color });
  }
}
