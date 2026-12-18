'use client';

import { useState, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { useAuth } from '@/lib/contexts/auth-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ArrowRight, Eye, EyeOff, LockKeyhole, Mail } from 'lucide-react';
import Image from 'next/image';
import styles from './login.module.css';
import { handleApiError } from '@/lib/utils/error-handler';

export const dynamic = 'force-static';

const loginSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: z.string().min(1, 'Password is required'),
});
type LoginFormData = z.infer<typeof loginSchema>;

export default function LoginPage() {
  const { login, user, loading } = useAuth();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [showSilverspace, setShowSilverspace] = useState(true);

  useEffect(() => {
    const timer = setInterval(() => {
      setShowSilverspace(prev => !prev);
    }, 4500);
    return () => clearInterval(timer);
  }, []);

  // All hooks must be above any conditional returns
  const { register, handleSubmit, formState: { errors } } = useForm<LoginFormData>({
    resolver: zodResolver(loginSchema),
  });

  const onSubmit = async (data: LoginFormData) => {
    setIsLoading(true); setError(null);
    try {
      // CrmSecurityGate owns navigation after native email MFA verification.
      await login(data.email, data.password);
    } catch (err: unknown) {
      setError(handleApiError(err, { title: 'Login Failed', showToast: true, retry: () => onSubmit(data) }));
    } finally { setIsLoading(false); }
  };

  // Don't render the login form while checking session or redirecting
  if (loading || user) return <main className="min-h-screen flex items-center justify-center" role="status">Checking your sign-in…</main>;

  const inputProps = {
    autoComplete: 'new-password',
    autoCorrect: 'off',
    autoCapitalize: 'none',
    spellCheck: false,
    'aria-autocomplete': 'none',
    'data-lpignore': 'true',
    'data-1p-ignore': 'true',
    'data-bwignore': 'true',
    disabled: isLoading,
  } as const;

  return (
    <main className={styles.page}>
      <div className={styles.layout}>
        <div className={styles.intro}>
          <div className={styles.brand}>CRM HUB</div>
          <div className={styles.message}>
            <p className={styles.headline}>Sales.<br />Resume.<br /><span>One workspace.</span></p>
            <p className={styles.description}>
              Track leads, request calls, and follow up on documents across both teams.
            </p>
          </div>
          <figure className={styles.flow}>
            <svg viewBox="0 0 224 56" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="6" y="12" width="46" height="30" rx="5" transform="rotate(-10 29 27)" fill="var(--input)" opacity=".55" />
              <rect x="10" y="15" width="46" height="31" rx="5" fill="var(--card)" />
              <g stroke="var(--info)">
                <circle cx="23" cy="27" r="3.5" />
                <path d="M16.5 38c0-7 13-7 13 0" />
              </g>
              <path d="M35 27h14m-14 6h9" />
              <path d="M64 30C94 3 130 54 160 27" strokeDasharray="2 5" />
              <path d="m153 27 8-1-2 8" stroke="var(--info)" />
              <circle cx="112" cy="29" r="7" fill="var(--info)" stroke="none" opacity=".2" />
              <circle cx="112" cy="29" r="3" fill="var(--info)" stroke="none" />
              <rect x="179" y="9" width="32" height="40" rx="4" transform="rotate(9 195 29)" fill="var(--input)" opacity=".55" />
              <path d="M179 6h18l10 10v28a4 4 0 0 1-4 4h-24a4 4 0 0 1-4-4V10a4 4 0 0 1 4-4Z" fill="var(--card)" />
              <path d="M197 6v10h10M182 28h17m-17 6h12m-12 6h9" />
              <path d="M182 20h8" stroke="var(--info)" />
              <circle cx="206" cy="42" r="9" fill="var(--card)" stroke="var(--info)" />
              <path d="m202 42 3 3 5-6" stroke="var(--info)" />
            </svg>
            <figcaption>Sales <span className="sr-only">to</span> <span>Resume</span></figcaption>
          </figure>
        </div>

        <section className={styles.panel} aria-labelledby="login-title">
          <span className={`${styles.logo} crm-brand`}>
            <Image src="/silverspace.png" alt="Silverspace Inc." width={88} height={88} loading="eager" style={{ opacity: showSilverspace ? 1 : 0 }} />
            <Image src="/vizva.png" alt="Vizva Inc." width={88} height={88} loading="eager" style={{ opacity: showSilverspace ? 0 : 1 }} />
          </span>
          <h1 id="login-title">Welcome back</h1>
          <p className={styles.subtitle}>Sign in to your CRM HUB workspace</p>

          <form onSubmit={handleSubmit(onSubmit)} noValidate autoComplete="off" data-lpignore="true">
            {error && <div role="alert" className={styles.alert}>{error}</div>}
            <div>
              <Label htmlFor="email">Email address</Label>
              <div className={styles.field}>
                <Mail size={18} aria-hidden />
                <Input
                  {...inputProps}
                  id="email"
                  type="email"
                  placeholder="you@company.com"
                  aria-invalid={!!errors.email}
                  aria-describedby={errors.email ? 'email-error' : undefined}
                  {...register('email')}
                />
              </div>
              {errors.email && <p id="email-error" className={styles.error}>{errors.email.message}</p>}
            </div>

            <div>
              <Label htmlFor="password">Password</Label>
              <div className={styles.field}>
                <LockKeyhole size={18} aria-hidden />
                <Input
                  {...inputProps}
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  placeholder="Enter your password"
                  aria-invalid={!!errors.password}
                  aria-describedby={errors.password ? 'password-error' : undefined}
                  {...register('password')}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(v => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
              {errors.password && <p id="password-error" className={styles.error}>{errors.password.message}</p>}
            </div>

            <Button type="submit" id="login-submit" loading={isLoading} className={styles.submit}>
              Sign in <ArrowRight size={18} aria-hidden />
            </Button>
          </form>

          <p className={styles.support}>
            Need help? <a href="mailto:abhirup.kumar@vizvainc.com">Contact support</a>
          </p>
        </section>
      </div>
    </main>
  );
}
