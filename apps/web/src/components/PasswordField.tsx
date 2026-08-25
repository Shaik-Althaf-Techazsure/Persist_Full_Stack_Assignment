'use client';

import { useState } from 'react';
import { Field, IconButton, type FieldProps } from './ui';
import { EyeIcon, EyeOffIcon } from './Icons';

/**
 * Password input with a reveal toggle.
 *
 * Worth the extra control: typo-blind password entry is a leading cause of
 * failed sign-ins, and the toggle is a well-understood affordance. It resets to
 * hidden on every render of a fresh field, and the button is excluded from the
 * tab order so it never sits between the field and the submit button.
 */
export function PasswordField(props: Omit<FieldProps, 'type'>) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative">
      <Field {...props} type={visible ? 'text' : 'password'} className="pr-11" />
      <IconButton
        label={visible ? 'Hide password' : 'Show password'}
        size="sm"
        tabIndex={-1}
        onClick={() => setVisible((v) => !v)}
        className="absolute right-2 top-[1.85rem]"
      >
        {visible ? <EyeOffIcon className="size-4" /> : <EyeIcon className="size-4" />}
      </IconButton>
    </div>
  );
}
