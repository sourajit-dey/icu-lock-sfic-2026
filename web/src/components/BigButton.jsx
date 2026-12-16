import Icon from "./Icon.jsx";
import { cx } from "./cx.js";

/**
 * The single action on a screen. 56 px on the ambulance screen
 * (`size="lg"`), 44 px on hospital and admin.
 */
export default function BigButton({
  as: Tag = "button",
  variant = "secondary",
  size,
  block = false,
  icon,
  className,
  children,
  ...rest
}) {
  return (
    <Tag
      className={cx(
        "btn",
        variant !== "secondary" && `btn--${variant}`,
        size === "lg" && "btn--lg",
        block && "btn--block",
        className,
      )}
      {...rest}
    >
      {icon ? <Icon name={icon} size={size === "lg" ? 20 : 18} /> : null}
      {children}
    </Tag>
  );
}
