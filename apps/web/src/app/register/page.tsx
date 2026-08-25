'use client';

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/components/AuthProvider';
import { AuthLayout } from '@/components/AuthLayout';
import { PasswordField } from '@/components/PasswordField';
import { Alert, Button, Field, cx } from '@/components/ui';
import { CheckIcon } from '@/components/Icons';
import { ApiError } from '@/lib/api';

const MIN_PASSWORD_LENGTH = 12;

/**
 * Mirrors the server's policy (length-led, per NIST SP 800-63B) purely as
 * feedback. The server re-validates everything; this only saves a round trip
 * and shows the user what "long enough" looks like as they type.
 */
function assessPassword(password: string) {
  const checks = [
    { label: `${MIN_PASSWORD_LENGTH}+ characters`, passed: password.length >= MIN_PASSWORD_LENGTH },
    { label: 'Mixed characters', passed: /[a-zA-Z]/.test(password) && /[\d\W_]/.test(password) },
    { label: 'Not a common phrase', passed: password.length > 0 && !/^(password|welcome|admin|letmein)/i.test(password) },
  ];

  const passed = checks.filter((c) => c.passed).length;
  const lengthScore = Math.min(70, (password.length / 18) * 70);
  const score = password.length === 0 ? 0 : Math.min(100, lengthScore + passed * 10);

  const label =
    password.length === 0
      ? ''
      : password.length < MIN_PASSWORD_LENGTH
        ? 'Too short'
        : score < 60
          ? 'Fair'
          : score < 85
            ? 'Good'
            : 'Strong';

  return { checks, score, label };
}

export default function RegisterPage() {
  const { register, user, initialising } = useAuth();
  const router = useRouter();

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!initialising && user) router.replace('/dashboard');
  }, [user, initialising, router]);

  const strength = useMemo(() => assessPassword(password), [password]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setFieldErrors({});
    setSubmitting(true);

    try {
      await register({ email, password, displayName });
      router.replace('/dashboard');
    } catch (caught) {
      if (caught instanceof ApiError) {
        setError(caught.message);
        setFieldErrors(caught.fieldErrors);
      } else {
        setError('Something went wrong. Please try again.');
      }
      setSubmitting(false);
    }
  }

  const tone =
    strength.score < 60 ? 'bg-danger' : strength.score < 85 ? 'bg-warning' : 'bg-success';

  return (
    <AuthLayout
      title="Create your account"
      subtitle="Private by default, shareable on demand."
      footer={
        <>
          Already registered?{' '}
          <Link
            href="/login"
            className="font-medium text-brand transition-colors hover:text-brand-strong hover:underline"
          >
            Sign in
          </Link>
        </>
      }
    >
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        {error && <Alert tone="danger">{error}</Alert>}

        <Field
          label="Name"
          name="displayName"
          autoComplete="name"
          autoFocus
          required
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          error={fieldErrors.displayName}
          placeholder="Ada Lovelace"
        />

        <Field
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={fieldErrors.email}
          placeholder="you@example.com"
        />

        <div className="space-y-3">
          <PasswordField
            label="Password"
            name="password"
            autoComplete="new-password"
            required
            minLength={MIN_PASSWORD_LENGTH}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={fieldErrors.password}
            hint={password ? undefined : 'A memorable passphrase beats a short, complicated password.'}
          />

          {password && (
            <div className="animate-rise-in-sm space-y-2.5">
              {/* Four segments rather than one bar: discrete progress is easier
                  to read at a glance than a continuously sliding fill. */}
              <div className="flex items-center gap-2">
                <div className="flex flex-1 gap-1" aria-hidden="true">
                  {[0, 1, 2, 3].map((segment) => (
                    <span
                      key={segment}
                      className={cx(
                        'h-1.5 flex-1 rounded-full transition-colors duration-300',
                        strength.score > segment * 25 ? tone : 'bg-surface-sunken',
                      )}
                    />
                  ))}
                </div>
                <span className="w-14 text-right text-xs font-medium text-content-muted">
                  {strength.label}
                </span>
              </div>

              <ul className="space-y-1">
                {strength.checks.map((check) => (
                  <li
                    key={check.label}
                    className={cx(
                      'flex items-center gap-1.5 text-xs transition-colors duration-200',
                      check.passed ? 'text-success' : 'text-content-subtle',
                    )}
                  >
                    <CheckIcon
                      className={cx(
                        'size-3.5 shrink-0 transition-[transform,opacity] duration-300',
                        check.passed ? 'scale-100 opacity-100' : 'scale-50 opacity-30',
                      )}
                    />
                    {check.label}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <Button type="submit" variant="primary" size="lg" loading={submitting} className="w-full">
          {submitting ? 'Creating account…' : 'Create account'}
        </Button>
      </form>
    </AuthLayout>
  );
}
