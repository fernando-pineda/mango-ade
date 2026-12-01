'use client';

import { motion, type Variants } from 'motion/react';

import {
  getVariants,
  useAnimateIconContext,
  IconWrapper,
  type IconProps,
} from '@animate-ui/react/icons';

type MicProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    capsule: {
      initial: { y: 0, transition: { duration: 0.25, ease: 'easeInOut' } },
      animate: { y: [0, -1.5, 0], transition: { duration: 0.4, ease: 'easeInOut' } },
    },
    stand: {},
  } satisfies Record<string, Variants>,
} as const;

function IconComponent({ size, ...props }: MicProps) {
  const { controls } = useAnimateIconContext();
  const variants = getVariants(animations);

  return (
    <motion.svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <motion.path
        d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"
        variants={variants.capsule}
        initial="initial"
        animate={controls}
      />
      <motion.path
        d="M19 10v2a7 7 0 0 1-14 0v-2"
        variants={variants.stand}
        initial="initial"
        animate={controls}
      />
      <motion.line
        x1={12}
        x2={12}
        y1={19}
        y2={22}
        variants={variants.stand}
        initial="initial"
        animate={controls}
      />
    </motion.svg>
  );
}

function Mic(props: MicProps) {
  return <IconWrapper icon={IconComponent} {...props} />;
}

export {
  animations,
  Mic,
  Mic as MicIcon,
  type MicProps,
  type MicProps as MicIconProps,
};
