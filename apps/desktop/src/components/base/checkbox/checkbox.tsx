import type { ReactNode, Ref } from "react";
import { CheckboxButton, CheckboxField } from "react-aria-components";
import type { CheckboxFieldProps } from "react-aria-components";
import { cx } from "@/utils/cx";
import { CheckboxGlyph, checkboxSizes } from "./checkbox-glyph";
import type { CheckboxSize } from "./checkbox-glyph";

export interface CheckboxProps extends Omit<CheckboxFieldProps, "children" | "className"> {
  children?: ReactNode;
  size?: CheckboxSize;
  className?: string;
  ref?: Ref<HTMLDivElement>;
}

export function Checkbox({ className, children, size = "md", ref, ...props }: CheckboxProps) {
  const s = checkboxSizes[size];

  return (
    <CheckboxField ref={ref} {...props} className={cx("inline-flex", className)}>
      <CheckboxButton
        className={(state) =>
          cx("group inline-flex items-center select-none", s.gap, state.isDisabled ? "cursor-not-allowed" : "cursor-pointer")
        }
      >
        {(state) => (
          <>
            <CheckboxGlyph state={state} size={size} />
            {children !== undefined && children !== null && (
              <span className={cx(s.label, "text-text-primary")}>{children}</span>
            )}
          </>
        )}
      </CheckboxButton>
    </CheckboxField>
  );
}
