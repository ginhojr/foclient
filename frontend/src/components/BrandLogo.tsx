import React from 'react';

interface BrandLogoProps {
  variant?: 'full' | 'icon';
  surface?: 'auto' | 'light' | 'dark';
  className?: string;
}

export function BrandLogo({
  variant = 'full',
  surface = 'auto',
  className = 'h-8 w-auto',
}: BrandLogoProps) {
  if (variant === 'icon') {
    return (
      <img
        src="/foclient-icon.png"
        alt="FOCLIENT"
        className={`object-contain select-none ${className}`}
        draggable={false}
      />
    );
  }

  if (surface === 'dark') {
    return (
      <img
        src="/foclient-logo-dark.png"
        alt="FOCLIENT"
        className={`object-contain select-none ${className}`}
        draggable={false}
      />
    );
  }

  if (surface === 'light') {
    return (
      <img
        src="/foclient-logo.png"
        alt="FOCLIENT"
        className={`object-contain select-none ${className}`}
        draggable={false}
      />
    );
  }

  return (
    <>
      <img
        src="/foclient-logo.png"
        alt="FOCLIENT"
        className={`object-contain select-none dark:hidden ${className}`}
        draggable={false}
      />
      <img
        src="/foclient-logo-dark.png"
        alt="FOCLIENT"
        className={`hidden dark:block object-contain select-none ${className}`}
        draggable={false}
      />
    </>
  );
}
