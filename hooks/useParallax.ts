import { MotionValue, useReducedMotion, useTransform } from 'framer-motion';

export const useParallax = <T extends number | string>(
  progress: MotionValue<number>,
  output: [T, T],
  input: [number, number] = [0, 1],
  restValue: T = output[1]
): MotionValue<T> => {
  const reduced = useReducedMotion();
  const isSmallOrTouch =
    typeof window !== 'undefined' &&
    window.matchMedia('(max-width: 768px), (pointer: coarse)').matches;
  const disableMotion = Boolean(reduced) || isSmallOrTouch;
  return useTransform(progress, input, disableMotion ? [restValue, restValue] : output);
};
