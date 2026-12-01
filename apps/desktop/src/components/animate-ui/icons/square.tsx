'use client';

import { motion, type Variants } from 'motion/react';

import {
  getVariants,
  useAnimateIconContext,
  IconWrapper,
  type IconProps,
} from '@animate-ui/react/icons';

type SquareProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    rect: {
      initial: { scale: 1 },
      animate: {
        scale: [1, 0.85, 1],
        transition: { duration: 0.35, ease: 'easeInOut' },
      },
    },
  } satisfies Record<string, Variants>,
} as const;

function IconComponent({ size, ...props }: SquareProps) {
  const { controls } = useAnimateIconContext();
  const variants = getVariants(animations);

  return (
    <motion.svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <motion.rect
        width={14}
        height={14}
        x={5}
        y={5}
        rx={2.5}
        variants={variants.rect}
        initial="initial"
        animate={controls}
      />
    </motion.svg>
  );
}

function Square(props: SquareProps) {
  return <IconWrapper icon={IconComponent} {...props} />;
}

export {
  animations,
  Square,
  Square as SquareIcon,
  type SquareProps,
  type SquareProps as SquareIconProps,
};