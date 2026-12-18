/**
 * The app's own UI kit: small, dependency-free components styled by
 * app/styles/ui.css. Prop names follow the ones the screens already used, so a
 * screen keeps its form logic and only its look changes.
 */

import { useEffect, useId, useRef, useState } from "react";
import type React from "react";
import { Link } from "react-router";

type Children = { children?: React.ReactNode };

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/** Spacing scale: "400" → 16px (one step = 4px). */
function space(gap: string | undefined, fallback = "400"): string {
  const n = Number(gap ?? fallback);
  return Number.isFinite(n) ? `${(n / 100) * 4}px` : `${(Number(fallback) / 100) * 4}px`;
}

function isExternal(url: string): boolean {
  return /^(https?:)?\/\//.test(url) || url.startsWith("mailto:");
}

// ── Icons ────────────────────────────────────────────────────────────────────

const ICON_PATHS = {
  tag: "M3 10.6V4a1 1 0 0 1 1-1h6.6a1 1 0 0 1 .7.3l5.4 5.4a1 1 0 0 1 0 1.4l-6.6 6.6a1 1 0 0 1-1.4 0L3.3 11.3a1 1 0 0 1-.3-.7zM7 6.2a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6z",
  sliders: "M4 6h7M15 6h1M4 14h1M9 14h7M13 4v4M7 12v4",
  pencil: "M4 16l1-4 8.5-8.5a1.4 1.4 0 0 1 2 0l1 1a1.4 1.4 0 0 1 0 2L8 15l-4 1z",
  upload: "M10 13V4M6.5 7.5 10 4l3.5 3.5M4 13v2a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-2",
  hash: "M7 3 5 17M14 3l-2 14M3 7.5h14M2.5 12.5h14",
  list: "M4 5h12M4 10h12M4 15h8",
  clock: "M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM10 6v4l2.5 2",
  check: "M4 10.5l4 4 8-9",
  alert: "M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM10 6.5v4M10 13.5v.2",
  x: "M5 5l10 10M15 5 5 15",
  arrowLeft: "M9 5l-5 5 5 5M4 10h12",
  arrowRight: "M11 5l5 5-5 5M16 10H4",
  chevronDown: "M5 8l5 5 5-5",
  chevronUp: "M5 12l5-5 5 5",
  box: "M3 6.5 10 3l7 3.5v7L10 17l-7-3.5v-7zM3 6.5 10 10l7-3.5M10 10v7",
  undo: "M7 5 3 9l4 4M3 9h8a5 5 0 0 1 0 10H8",
  download: "M10 4v9M6.5 9.5 10 13l3.5-3.5M4 14v1a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-1",
  info: "M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM10 9v4.5M10 6.5v.2",
} as const;

export type IconName = keyof typeof ICON_PATHS;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

/** Icon in a tinted rounded square. */
export function IconTile({
  name,
  tone = "brand",
  size = 40,
}: {
  name: IconName;
  tone?: "brand" | "info" | "critical" | "warning" | "dark";
  size?: number;
}) {
  return (
    <span className={`nv-icon-tile nv-icon-tile--${tone}`} style={{ width: size, height: size }}>
      <Icon name={name} size={Math.round(size / 2)} />
    </span>
  );
}

// ── Layout ───────────────────────────────────────────────────────────────────

interface PageAction {
  content: string;
  url?: string;
  onAction?: () => void;
}

const BACK_LABELS: Record<string, string> = { "/app": "Dashboard", "/app/jobs": "Jobs" };

export function Page({
  title,
  subtitle,
  backAction,
  titleMetadata,
  primaryAction,
  secondaryActions,
  narrow,
  children,
}: {
  title: string;
  subtitle?: React.ReactNode;
  backAction?: { url: string; content?: string };
  titleMetadata?: React.ReactNode;
  primaryAction?: PageAction;
  secondaryActions?: PageAction[];
  narrow?: boolean;
} & Children) {
  const hasActions = Boolean(primaryAction) || Boolean(secondaryActions?.length);
  return (
    <div className={cx("nv-page", narrow && "nv-page--narrow")}>
      <header className="nv-page__header">
        <div className="nv-page__heading">
          {backAction && (
            <Link className="nv-page__back" to={backAction.url}>
              <Icon name="arrowLeft" size={14} />
              {backAction.content ?? BACK_LABELS[backAction.url] ?? "Back"}
            </Link>
          )}
          <div className="nv-page__title-row">
            <h1 className="nv-page__title">{title}</h1>
            {titleMetadata}
          </div>
          {subtitle && <p className="nv-page__subtitle">{subtitle}</p>}
        </div>
        {hasActions && (
          <div className="nv-page__actions">
            {secondaryActions?.map((a) => (
              <Button key={a.content} url={a.url} onClick={a.onAction}>
                {a.content}
              </Button>
            ))}
            {primaryAction && (
              <Button variant="primary" url={primaryAction.url} onClick={primaryAction.onAction}>
                {primaryAction.content}
              </Button>
            )}
          </div>
        )}
      </header>
      {children}
    </div>
  );
}

function LayoutSection({ variant, children }: { variant?: "oneThird" | "fullWidth" } & Children) {
  return (
    <div className={cx("nv-layout__section", variant === "oneThird" && "nv-layout__section--aside")}>
      {children}
    </div>
  );
}

export function Layout({ children }: Children) {
  return <div className="nv-layout">{children}</div>;
}
Layout.Section = LayoutSection;

export function Card({
  padding,
  tone,
  className,
  children,
}: { padding?: string; tone?: "dark"; className?: string } & Children) {
  return (
    <section
      className={cx("nv-card", padding === "0" && "nv-card--flush", tone === "dark" && "nv-card--dark", className)}
    >
      {children}
    </section>
  );
}

export function BlockStack({
  gap,
  inlineAlign,
  children,
}: { gap?: string; inlineAlign?: "start" | "center" | "end" | "stretch" } & Children) {
  const align = inlineAlign === "start" ? "flex-start" : inlineAlign === "end" ? "flex-end" : inlineAlign;
  return (
    <div className="nv-stack" style={{ gap: space(gap), alignItems: align }}>
      {children}
    </div>
  );
}

export function InlineStack({
  gap,
  align,
  blockAlign,
  wrap = true,
  children,
}: {
  gap?: string;
  align?: "start" | "center" | "end" | "space-between" | "space-around" | "space-evenly";
  blockAlign?: "start" | "center" | "end" | "baseline" | "stretch";
  wrap?: boolean;
} & Children) {
  const flex = (v: string | undefined) => (v === "start" ? "flex-start" : v === "end" ? "flex-end" : v);
  return (
    <div
      className="nv-inline"
      style={{
        gap: space(gap, "200"),
        justifyContent: flex(align),
        alignItems: flex(blockAlign),
        flexWrap: wrap ? "wrap" : "nowrap",
      }}
    >
      {children}
    </div>
  );
}

type Columns = number | { xs?: number; sm?: number; md?: number; lg?: number };

export function InlineGrid({ columns = 1, gap, children }: { columns?: Columns; gap?: string } & Children) {
  const c = typeof columns === "number" ? { xs: columns } : columns;
  const xs = c.xs ?? 1;
  const sm = c.sm ?? xs;
  const md = c.md ?? sm;
  const lg = c.lg ?? md;
  const style = {
    gap: space(gap),
    "--nv-c-xs": xs,
    "--nv-c-sm": sm,
    "--nv-c-md": md,
    "--nv-c-lg": lg,
  } as React.CSSProperties;
  return (
    <div className="nv-grid" style={style}>
      {children}
    </div>
  );
}

// ── Text and status ──────────────────────────────────────────────────────────

export function Text({
  as = "span",
  variant = "bodyMd",
  tone,
  fontWeight,
  alignment,
  truncate,
  children,
}: {
  as?: "h1" | "h2" | "h3" | "h4" | "p" | "span" | "dt" | "dd" | "strong";
  variant?: string;
  tone?: "subdued" | "critical" | "success" | "caution" | "inherit";
  fontWeight?: "regular" | "medium" | "semibold" | "bold";
  alignment?: "start" | "center" | "end";
  truncate?: boolean;
} & Children) {
  const Tag = as as React.ElementType;
  return (
    <Tag
      className={cx(
        "nv-text",
        `nv-text--${variant}`,
        tone && `nv-text--${tone}`,
        fontWeight && `nv-text--w-${fontWeight}`,
        truncate && "nv-text--truncate",
      )}
      style={alignment ? { textAlign: alignment } : undefined}
    >
      {children}
    </Tag>
  );
}

export type BadgeTone =
  | "success"
  | "info"
  | "attention"
  | "warning"
  | "critical"
  | "magic"
  | "new"
  | undefined;

export function Badge({ tone, children }: { tone?: BadgeTone } & Children) {
  return <span className={cx("nv-badge", tone && `nv-badge--${tone}`)}>{children}</span>;
}

export function Banner({
  tone = "info",
  title,
  children,
}: { tone?: "info" | "success" | "warning" | "critical"; title?: string } & Children) {
  return (
    <div className={`nv-banner nv-banner--${tone}`} role={tone === "critical" ? "alert" : "status"}>
      <span className="nv-banner__icon">
        <Icon name={tone === "success" ? "check" : tone === "info" ? "info" : "alert"} size={18} />
      </span>
      <div className="nv-banner__body">
        {title && <p className="nv-banner__title">{title}</p>}
        {children}
      </div>
    </div>
  );
}

export function Tag({ onRemove, children }: { onRemove?: () => void } & Children) {
  return (
    <span className="nv-tag">
      {children}
      {onRemove && (
        <button type="button" className="nv-tag__remove" onClick={onRemove} aria-label="Remove">
          <Icon name="x" size={12} />
        </button>
      )}
    </span>
  );
}

export function Spinner({
  size = "small",
  accessibilityLabel = "Loading",
}: {
  size?: "small" | "large";
  accessibilityLabel?: string;
}) {
  return <span className={`nv-spinner nv-spinner--${size}`} role="status" aria-label={accessibilityLabel} />;
}

export function ProgressBar({
  progress = 0,
  size = "medium",
  tone = "success",
}: {
  progress?: number;
  size?: "small" | "medium" | "large";
  tone?: "success" | "primary" | "critical" | "highlight";
}) {
  const pct = Math.max(0, Math.min(100, progress));
  return (
    <div
      className={`nv-progress nv-progress--${size} nv-progress--${tone}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
    >
      <div className="nv-progress__bar" style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Thumbnail({
  source,
  alt,
  size = "medium",
}: {
  source: string;
  alt: string;
  size?: "small" | "medium" | "large";
}) {
  return (
    <span className={`nv-thumb nv-thumb--${size}`}>
      <img src={source} alt={alt} loading="lazy" />
    </span>
  );
}

function ListItem({ children }: Children) {
  return <li>{children}</li>;
}

export function List({ type = "bullet", children }: { type?: "bullet" | "number" } & Children) {
  return type === "number" ? <ol className="nv-list">{children}</ol> : <ul className="nv-list">{children}</ul>;
}
List.Item = ListItem;

/** The three steps every change goes through. `active` is 1, 2 or 3. */
export function Stepper({ active }: { active: 1 | 2 | 3 }) {
  const steps = ["Set up", "Preview", "Apply"];
  return (
    <ol className="nv-stepper" aria-label="Progress">
      {steps.map((label, i) => {
        const n = i + 1;
        const state = n < active ? "done" : n === active ? "current" : "todo";
        return (
          <li
            key={label}
            className={`nv-stepper__item nv-stepper__item--${state}`}
            aria-current={state === "current" ? "step" : undefined}
          >
            <span className="nv-stepper__dot">{state === "done" ? <Icon name="check" size={12} /> : n}</span>
            {label}
          </li>
        );
      })}
    </ol>
  );
}

// ── Buttons ──────────────────────────────────────────────────────────────────

export function Button({
  url,
  variant = "secondary",
  tone,
  size = "medium",
  submit,
  loading,
  disabled,
  pressed,
  disclosure,
  fullWidth,
  onClick,
  accessibilityLabel,
  children,
}: {
  url?: string;
  variant?: "primary" | "secondary" | "plain" | "tertiary";
  tone?: "critical" | "success";
  size?: "micro" | "slim" | "medium" | "large";
  submit?: boolean;
  loading?: boolean;
  disabled?: boolean;
  pressed?: boolean;
  disclosure?: boolean | "up" | "down";
  fullWidth?: boolean;
  onClick?: () => void;
  accessibilityLabel?: string;
} & Children) {
  const inactive = Boolean(disabled) || Boolean(loading);
  const className = cx(
    "nv-btn",
    `nv-btn--${variant}`,
    `nv-btn--${size}`,
    tone && `nv-btn--${tone}`,
    pressed && "nv-btn--pressed",
    fullWidth && "nv-btn--full",
    inactive && "nv-btn--disabled",
  );
  const content = (
    <>
      {loading && <Spinner size="small" />}
      {children}
      {disclosure && <Icon name={disclosure === "up" ? "chevronUp" : "chevronDown"} size={14} />}
    </>
  );

  if (url && !inactive) {
    return isExternal(url) ? (
      <a className={className} href={url} target="_blank" rel="noopener noreferrer" aria-label={accessibilityLabel}>
        {content}
      </a>
    ) : (
      <Link className={className} to={url} onClick={onClick} aria-label={accessibilityLabel}>
        {content}
      </Link>
    );
  }
  return (
    <button
      type={submit ? "submit" : "button"}
      className={className}
      disabled={inactive}
      aria-pressed={pressed}
      aria-busy={loading || undefined}
      aria-label={accessibilityLabel}
      onClick={onClick}
    >
      {content}
    </button>
  );
}

export function ButtonGroup({ variant, children }: { variant?: "segmented" } & Children) {
  return <div className={cx("nv-btn-group", variant === "segmented" && "nv-btn-group--segmented")}>{children}</div>;
}

// ── Form controls ────────────────────────────────────────────────────────────

export function TextField({
  label,
  labelHidden,
  value,
  onChange,
  type = "text",
  name,
  min,
  max,
  step,
  maxLength,
  prefix,
  suffix,
  placeholder,
  helpText,
  error,
  disabled,
  multiline,
  autoComplete = "off",
}: {
  label: string;
  labelHidden?: boolean;
  value?: string;
  onChange?: (value: string) => void;
  type?: string;
  name?: string;
  min?: number | string;
  max?: number | string;
  step?: number | string;
  maxLength?: number;
  prefix?: React.ReactNode;
  suffix?: React.ReactNode;
  placeholder?: string;
  helpText?: React.ReactNode;
  error?: React.ReactNode;
  disabled?: boolean;
  multiline?: boolean | number;
  autoComplete?: string;
}) {
  const id = useId();
  const describedBy = error ? `${id}-err` : helpText ? `${id}-help` : undefined;
  const shared = {
    id,
    name,
    value: value ?? "",
    placeholder,
    disabled,
    maxLength,
    autoComplete,
    "aria-describedby": describedBy,
    "aria-invalid": error ? true : undefined,
  };
  return (
    <div className="nv-field">
      <label className={cx("nv-field__label", labelHidden && "nv-sr-only")} htmlFor={id}>
        {label}
      </label>
      <div className={cx("nv-input", Boolean(error) && "nv-input--error", disabled && "nv-input--disabled")}>
        {prefix && <span className="nv-input__affix">{prefix}</span>}
        {multiline ? (
          <textarea
            {...shared}
            rows={typeof multiline === "number" ? multiline : 3}
            onChange={(e) => onChange?.(e.target.value)}
          />
        ) : (
          <input {...shared} type={type} min={min} max={max} step={step} onChange={(e) => onChange?.(e.target.value)} />
        )}
        {suffix && <span className="nv-input__affix">{suffix}</span>}
      </div>
      {error ? (
        <p className="nv-field__error" id={`${id}-err`}>
          {error}
        </p>
      ) : (
        helpText && (
          <p className="nv-field__help" id={`${id}-help`}>
            {helpText}
          </p>
        )
      )}
    </div>
  );
}

type Option = string | { label: string; value: string; disabled?: boolean };

export function Select({
  label,
  labelInline,
  labelHidden,
  options,
  value,
  onChange,
  name,
  helpText,
  disabled,
}: {
  label: string;
  labelInline?: boolean;
  labelHidden?: boolean;
  options: Option[];
  value?: string;
  onChange?: (value: string) => void;
  name?: string;
  helpText?: React.ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className={cx("nv-field", labelInline && "nv-field--inline")}>
      <label className={cx("nv-field__label", labelHidden && "nv-sr-only")} htmlFor={id}>
        {label}
      </label>
      <div className="nv-input nv-input--select">
        <select
          id={id}
          name={name}
          value={value}
          disabled={disabled}
          aria-describedby={helpText ? `${id}-help` : undefined}
          onChange={(e) => onChange?.(e.target.value)}
        >
          {options.map((o) => {
            const opt = typeof o === "string" ? { label: o, value: o } : o;
            return (
              <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                {opt.label}
              </option>
            );
          })}
        </select>
        <span className="nv-input__chevron">
          <Icon name="chevronDown" size={14} />
        </span>
      </div>
      {helpText && (
        <p className="nv-field__help" id={`${id}-help`}>
          {helpText}
        </p>
      )}
    </div>
  );
}

function Choice({
  type,
  label,
  checked,
  onChange,
  helpText,
  disabled,
  id,
  name,
}: {
  type: "checkbox" | "radio";
  label: React.ReactNode;
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  helpText?: React.ReactNode;
  disabled?: boolean;
  id?: string;
  name?: string;
}) {
  const autoId = useId();
  const inputId = id ?? autoId;
  return (
    <div className={cx("nv-choice", disabled && "nv-choice--disabled")}>
      <input
        id={inputId}
        type={type}
        name={name}
        checked={Boolean(checked)}
        disabled={disabled}
        aria-describedby={helpText ? `${inputId}-help` : undefined}
        onChange={(e) => onChange?.(e.target.checked)}
      />
      <div className="nv-choice__text">
        <label htmlFor={inputId}>{label}</label>
        {helpText && (
          <p className="nv-field__help" id={`${inputId}-help`}>
            {helpText}
          </p>
        )}
      </div>
    </div>
  );
}

type ChoiceProps = Omit<Parameters<typeof Choice>[0], "type">;

export function Checkbox(props: ChoiceProps) {
  return <Choice type="checkbox" {...props} />;
}

export function RadioButton(props: ChoiceProps) {
  return <Choice type="radio" {...props} />;
}

export function ChoiceList({
  title,
  choices,
  selected,
  onChange,
  allowMultiple,
}: {
  title: string;
  choices: Array<{ label: string; value: string; helpText?: React.ReactNode; disabled?: boolean }>;
  selected: string[];
  onChange: (selected: string[]) => void;
  allowMultiple?: boolean;
}) {
  const name = useId();
  return (
    <fieldset className="nv-choice-list">
      <legend className="nv-field__label">{title}</legend>
      <div className="nv-choice-list__items">
        {choices.map((c) => (
          <Choice
            key={c.value}
            type={allowMultiple ? "checkbox" : "radio"}
            name={name}
            label={c.label}
            helpText={c.helpText}
            disabled={c.disabled}
            checked={selected.includes(c.value)}
            onChange={(on) => {
              if (!allowMultiple) return onChange([c.value]);
              onChange(on ? [...selected, c.value] : selected.filter((v) => v !== c.value));
            }}
          />
        ))}
      </div>
    </fieldset>
  );
}

function FileUpload({ actionTitle = "Add file", actionHint }: { actionTitle?: string; actionHint?: string }) {
  return (
    <div className="nv-dropzone__prompt">
      <span className="nv-icon-tile nv-icon-tile--brand" style={{ width: 44, height: 44 }}>
        <Icon name="upload" size={22} />
      </span>
      <span className="nv-btn nv-btn--secondary nv-btn--medium">{actionTitle}</span>
      {actionHint && <span className="nv-field__help">{actionHint}</span>}
    </div>
  );
}

export function DropZone({
  accept,
  allowMultiple = true,
  onDrop,
  children,
}: {
  accept?: string;
  type?: "file" | "image" | "video";
  allowMultiple?: boolean;
  onDrop?: (files: File[], accepted: File[], rejected: File[]) => void;
} & Children) {
  const [over, setOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  function handle(list: FileList | null) {
    const files = Array.from(list ?? []);
    if (files.length === 0) return;
    const picked = allowMultiple ? files : files.slice(0, 1);
    const wanted = (accept ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const matches = (f: File) =>
      wanted.length === 0 ||
      wanted.some((w) =>
        w.startsWith(".")
          ? f.name.toLowerCase().endsWith(w)
          : w.endsWith("/*")
            ? f.type.startsWith(w.slice(0, -1))
            : f.type === w,
      );
    onDrop?.(picked, picked.filter(matches), picked.filter((f) => !matches(f)));
  }

  return (
    <label
      className={cx("nv-dropzone", over && "nv-dropzone--over")}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        handle(e.dataTransfer.files);
      }}
    >
      <input
        ref={inputRef}
        className="nv-sr-only"
        type="file"
        accept={accept}
        multiple={allowMultiple}
        onChange={(e) => {
          handle(e.target.files);
          // Let the same file be chosen again after a fix.
          if (inputRef.current) inputRef.current.value = "";
        }}
      />
      {children}
    </label>
  );
}
DropZone.FileUpload = FileUpload;

// ── Disclosure, tables, overlays ─────────────────────────────────────────────

export function Collapsible({ id, open, children }: { id: string; open: boolean } & Children) {
  return (
    <div id={id} hidden={!open}>
      {open ? children : null}
    </div>
  );
}

export function DataTable({
  headings,
  rows,
  columnContentTypes,
  truncate,
}: {
  headings: React.ReactNode[];
  rows: React.ReactNode[][];
  columnContentTypes?: Array<"text" | "numeric">;
  truncate?: boolean;
}) {
  const numeric = (i: number) => columnContentTypes?.[i] === "numeric";
  return (
    <div className="nv-table-wrap">
      <table className={cx("nv-table", truncate && "nv-table--truncate")}>
        <thead>
          <tr>
            {headings.map((h, i) => (
              <th key={i} scope="col" className={numeric(i) ? "nv-table__num" : undefined}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, i) => (
                <td key={i} className={numeric(i) ? "nv-table__num" : undefined}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pagination({
  hasPrevious,
  onPrevious,
  hasNext,
  onNext,
}: {
  hasPrevious?: boolean;
  onPrevious?: () => void;
  hasNext?: boolean;
  onNext?: () => void;
}) {
  return (
    <nav className="nv-pagination" aria-label="Pagination">
      <button type="button" className="nv-btn nv-btn--secondary nv-btn--slim" disabled={!hasPrevious} onClick={onPrevious} aria-label="Previous page">
        <Icon name="arrowLeft" size={16} />
      </button>
      <button type="button" className="nv-btn nv-btn--secondary nv-btn--slim" disabled={!hasNext} onClick={onNext} aria-label="Next page">
        <Icon name="arrowRight" size={16} />
      </button>
    </nav>
  );
}

export function EmptyState({
  heading,
  action,
  icon = "box",
  children,
}: {
  heading: string;
  action?: PageAction;
  /** Accepted for compatibility; the kit draws its own icon. */
  image?: string;
  icon?: IconName;
} & Children) {
  return (
    <div className="nv-empty">
      <IconTile name={icon} size={52} />
      <h3 className="nv-empty__heading">{heading}</h3>
      {children && <div className="nv-empty__body">{children}</div>}
      {action && (
        <Button variant="primary" url={action.url} onClick={action.onAction}>
          {action.content}
        </Button>
      )}
    </div>
  );
}

interface ModalAction {
  content: string;
  onAction?: () => void;
  destructive?: boolean;
  loading?: boolean;
  disabled?: boolean;
}

function ModalSection({ children }: Children) {
  return <div className="nv-modal__section">{children}</div>;
}

export function Modal({
  open,
  onClose,
  title,
  primaryAction,
  secondaryActions,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  primaryAction?: ModalAction;
  secondaryActions?: ModalAction[];
} & Children) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="nv-modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="nv-modal__panel" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={panelRef}>
        <div className="nv-modal__head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="nv-modal__close" onClick={onClose} aria-label="Close">
            <Icon name="x" size={16} />
          </button>
        </div>
        <div className="nv-modal__body">{children}</div>
        {(primaryAction || secondaryActions?.length) && (
          <div className="nv-modal__foot">
            {secondaryActions?.map((a) => (
              <Button key={a.content} onClick={a.onAction} disabled={a.disabled} loading={a.loading}>
                {a.content}
              </Button>
            ))}
            {primaryAction && (
              <Button
                variant="primary"
                tone={primaryAction.destructive ? "critical" : undefined}
                onClick={primaryAction.onAction}
                loading={primaryAction.loading}
                disabled={primaryAction.disabled}
              >
                {primaryAction.content}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
Modal.Section = ModalSection;
