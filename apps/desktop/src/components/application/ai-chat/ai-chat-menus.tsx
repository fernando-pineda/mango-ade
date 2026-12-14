import { useRef, useState } from "react";
import { RiArrowDownSLine, RiCloseLine, RiSearchLine } from "@remixicon/react";
import { motion } from "motion/react";
import {
  Button as AriaButton,
  Dialog as AriaDialog,
  DialogTrigger as AriaDialogTrigger,
  Popover as AriaPopover,
  Slider as AriaSlider,
  SliderThumb as AriaSliderThumb,
  SliderTrack as AriaSliderTrack,
} from "react-aria-components";
import { Input } from "@/components/base/input/input";
import { RadioDot } from "@/components/base/radio/radio";
import { cx } from "@/utils/cx";
import { useDismissOnOutsidePress, useTriggerToggle } from "@/utils/use-dismiss-on-outside-press";

export interface MenuChoice {
  id: string;
  name: string;
  description?: string | null;
}

const POPOVER_CLASSES = cx(
  "w-[266px] max-w-[calc(100vw-32px)] origin-bottom-left",
  "rounded-2xl border border-border-button-default bg-background-primary-default p-2.5 shadow-dropdown",
  "transition duration-150 ease-out",
  "data-[entering]:opacity-0 data-[entering]:scale-95 data-[entering]:blur-[2px]",
  "data-[exiting]:opacity-0 data-[exiting]:scale-95 data-[exiting]:blur-[2px]",
);

export function filterModels(models: readonly MenuChoice[], query: string): readonly MenuChoice[] {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return models;
  return models.filter((option) => {
    const haystack = [option.name, option.id, option.description].join(" ").toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

export function EffortSlider({
  levels,
  value,
  onChange,
  onChangeEnd,
}: {
  levels: readonly MenuChoice[];
  value: number;
  onChange: (value: number) => void;
  onChangeEnd: (value: number) => void;
}) {
  const last = Math.max(levels.length - 1, 0);
  const fraction = last === 0 ? 1 : value / last;
  return (
    <AriaSlider
      aria-label="Effort"
      minValue={0}
      maxValue={last}
      step={1}
      value={value}
      isDisabled={last === 0}
      onChange={(next) => onChange(next as number)}
      onChangeEnd={(next) => onChangeEnd(next as number)}
      className="w-full"
    >
      <div className="relative h-[27px] w-full overflow-hidden rounded-lg bg-background-secondary-default">
        <div
          className="absolute inset-y-0 start-0 rounded-lg bg-background-tertiary-hover transition-[width] duration-150 ease-out"
          style={{ width: `calc(${fraction} * (100% - 21px) + 21px)` }}
        />
        <div className="absolute inset-x-[9px] top-[7px] flex h-[13px] items-center justify-between">
          {levels.map((level, index) => (
            <motion.span
              key={level.id}
              animate={{ opacity: index > value ? 0.3 : 1 }}
              transition={{ duration: 0.3, ease: "easeOut" }}
              className="h-full w-[3px] rounded-[2px] bg-foreground-icon-tertiary"
            />
          ))}
        </div>
        <div className="absolute inset-x-[10.5px] inset-y-0">
          <AriaSliderTrack className="h-full w-full">
            <AriaSliderThumb className="top-1/2 h-[27px] w-[21px] cursor-grab rounded-[7px] border border-border-checkbox-default bg-background-primary-default shadow-xs outline-none transition-shadow data-[dragging]:cursor-grabbing data-[focus-visible]:ring-2 data-[focus-visible]:ring-border-focus-ring" />
          </AriaSliderTrack>
        </div>
      </div>
    </AriaSlider>
  );
}

export function ModelSettingsPanel({
  models,
  model,
  onModelChange,
  efforts,
  effort,
  onEffortChange,
}: {
  models: readonly MenuChoice[];
  model: string | null;
  onModelChange: (model: string) => void;
  efforts: readonly MenuChoice[];
  effort: string | null;
  onEffortChange: (effort: string) => void;
}) {
  const [dragged, setDragged] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const visibleModels = filterModels(models, query);
  const effortIndex =
    dragged ??
    Math.max(
      efforts.findIndex((option) => option.id === effort),
      0,
    );
  const effortName = efforts[effortIndex]?.name;
  return (
    <div className="flex flex-col">
      {models.length > 0 && (
        <div className="flex w-full flex-col gap-1 pt-1">
          <span className="ps-2 text-body-medium text-text-secondary">Models</span>
          <Input
            aria-label="Search models"
            className="w-full"
            leadingIcon={RiSearchLine}
            placeholder="Search models..."
            size="small"
            value={query}
            onChange={setQuery}
            trailingAddon={
              query === "" ? undefined : (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setQuery("")}
                  className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground-icon-tertiary outline-none transition-colors hover:text-foreground-icon-secondary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                >
                  <RiCloseLine className="size-4" aria-hidden />
                </button>
              )
            }
          />
          <div
            className="flex max-h-72 w-full flex-col gap-1 overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            role="radiogroup"
            aria-label="Model"
          >
            {visibleModels.map((option) => (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={option.id === model}
                title={option.description || option.name}
                data-model-option={option.id}
                onClick={() => onModelChange(option.id)}
                className={cx(
                  "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-2lg px-2 py-1.5 outline-none transition-colors",
                  option.id === model
                    ? "bg-background-primary-hover"
                    : "hover:bg-background-primary-hover focus-visible:bg-background-primary-hover",
                )}
              >
                <span className="line-clamp-2 min-w-0 break-words text-start text-body-medium text-text-primary">
                  {option.name}
                </span>
                <RadioDot selected={option.id === model} />
              </button>
            ))}
          </div>
          {visibleModels.length === 0 && (
            <span className="px-2 py-1.5 text-body-medium text-text-tertiary" data-model-empty="" role="status">
              No matching models
            </span>
          )}
        </div>
      )}

      {models.length > 0 && efforts.length > 0 && <div className="-mx-1 my-1 h-px bg-border-button-default" />}

      {efforts.length > 0 && (
        <div className="flex w-full flex-col gap-1 pt-1" data-effort-section="">
          <span className="ps-2 text-body-medium text-text-secondary">
            Effort{" "}
            <motion.span
              key={effortName}
              initial={{ opacity: 0, filter: "blur(4px)" }}
              animate={{ opacity: 1, filter: "blur(0px)" }}
              transition={{ duration: 0.35, ease: "easeOut" }}
              className="inline-block text-text-primary"
            >
              {effortName}
            </motion.span>
          </span>
          <div className="flex w-full flex-col gap-1">
            <div className="flex w-full items-center justify-between px-2">
              <span className="text-body-2-medium whitespace-nowrap text-text-secondary">Faster</span>
              <span className="text-body-2-medium whitespace-nowrap text-text-secondary">Smarter</span>
            </div>
            <div className="w-full px-2 pb-2">
              <EffortSlider
                levels={efforts}
                value={effortIndex}
                onChange={setDragged}
                onChangeEnd={(index) => {
                  setDragged(null);
                  const next = efforts[index];
                  if (next && next.id !== effort) onEffortChange(next.id);
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function ModelMenu({
  models,
  model,
  onModelChange,
  efforts,
  effort,
  onEffortChange,
  isDisabled = false,
}: {
  models: readonly MenuChoice[];
  model: string | null;
  onModelChange: (model: string) => void;
  efforts: readonly MenuChoice[];
  effort: string | null;
  onEffortChange: (effort: string) => void;
  isDisabled?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLElement>(null);
  useDismissOnOutsidePress(isOpen, () => setIsOpen(false), [triggerRef, popoverRef]);
  const allowOpenChange = useTriggerToggle(isOpen, triggerRef);
  const modelName = models.find((option) => option.id === model)?.name;
  const effortName = efforts.find((option) => option.id === effort)?.name;

  return (
    <AriaDialogTrigger
      isOpen={isOpen}
      onOpenChange={(next) => allowOpenChange(next) && setIsOpen(next)}
    >
      <AriaButton
        ref={triggerRef}
        aria-label="Model and effort"
        data-model-menu=""
        isDisabled={isDisabled}
        className="flex h-8 max-w-56 shrink-0 cursor-pointer items-center justify-center gap-0.5 rounded-xl py-1.5 pe-1 ps-2 outline-none transition-colors duration-150 ease hover:bg-background-primary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-default disabled:opacity-50"
      >
        <span className="truncate px-0.5 text-body-medium whitespace-nowrap text-text-secondary">
          {[modelName ?? (models.length > 0 ? "Model" : null), effortName].filter(Boolean).join(" · ")}
        </span>
        <RiArrowDownSLine
          className={cx(
            "size-[18px] shrink-0 text-foreground-icon-secondary transition-transform duration-200 ease",
            isOpen && "rotate-180",
          )}
          aria-hidden
        />
      </AriaButton>

      <AriaPopover
        ref={popoverRef}
        isNonModal
        placement="top end"
        offset={8}
        className={cx(POPOVER_CLASSES, "rounded-[14px] p-1")}
      >
        <AriaDialog aria-label="Model settings" className="flex flex-col outline-none">
          <ModelSettingsPanel
            models={models}
            model={model}
            onModelChange={(next) => {
              if (next !== model) onModelChange(next);
              setIsOpen(false);
            }}
            efforts={efforts}
            effort={effort}
            onEffortChange={onEffortChange}
          />
        </AriaDialog>
      </AriaPopover>
    </AriaDialogTrigger>
  );
}
