"use client";

import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Button, type ButtonSize, type ButtonVariant } from "./Button";
import { Tooltip } from "./Tooltip";

export type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "aria-label"> & {
  /** The accessible name, also shown as the tooltip. */
  label: string;
  icon: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  /** Keyboard shortcut shown in the tooltip, such as "N". */
  shortcut?: string;
  tooltipSide?: "top" | "bottom";
};

/** An icon-only button with an accessible name and a tooltip on hover and keyboard focus. */
export function IconButton({
  label,
  icon,
  variant = "quiet",
  size = "md",
  shortcut,
  tooltipSide,
  ...rest
}: IconButtonProps) {
  return (
    // While the button's own menu or popover is open, its tooltip would sit over the panel.
    <Tooltip label={label} shortcut={shortcut} side={tooltipSide} hidden={rest["aria-expanded"] === true}>
      <Button {...rest} variant={variant} size={size} icon={icon} aria-label={label} aria-keyshortcuts={shortcut} />
    </Tooltip>
  );
}
