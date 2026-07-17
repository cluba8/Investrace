import { forwardRef, type InputHTMLAttributes } from "react";

type NumericInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "inputMode"> & {
  integer?: boolean;
};

/**
 * Shared numeric text field. It deliberately uses type="text" so browsers do
 * not render stepper arrows; inputMode still opens a numeric keyboard on mobile.
 */
export const NumericInput = forwardRef<HTMLInputElement, NumericInputProps>(function NumericInput(
  { integer = false, autoComplete = "off", ...props },
  ref,
) {
  return <input {...props} ref={ref} type="text" inputMode={integer ? "numeric" : "decimal"} autoComplete={autoComplete} data-numeric-input="true" />;
});
