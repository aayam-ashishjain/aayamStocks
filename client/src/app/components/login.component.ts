import { AfterViewInit, Component, ElementRef, NgZone, ViewChild, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../services/auth.service';

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize: (cfg: { client_id: string; callback: (res: { credential: string }) => void }) => void;
          renderButton: (el: HTMLElement, opts: Record<string, unknown>) => void;
        };
      };
    };
  }
}

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="auth-shell">
      <div class="auth-card">
        <div class="brand">
          <div class="brand-badge">₹</div>
          <div>
            <h1>aayamStocks</h1>
            <p>Portfolio, FIFO Capital Gains &amp; Live Sheet Tracker</p>
          </div>
        </div>

        <div class="mode-tabs">
          <button type="button" [class.active]="mode() === 'login'" (click)="setMode('login')">Sign In</button>
          <button type="button" [class.active]="mode() === 'register'" (click)="setMode('register')">Create Account</button>
        </div>

        @if (error()) {
          <div class="error-box">{{ error() }}</div>
        }

        <form (ngSubmit)="submit()" class="auth-form">
          @if (mode() === 'register') {
            <label>
              <span>Full Name</span>
              <input [(ngModel)]="name" name="name" placeholder="Ashish Jain" required />
            </label>
          }

          <label>
            <span>Email Address</span>
            <input [(ngModel)]="email" name="email" type="email" placeholder="you@gmail.com" required />
          </label>

          <label>
            <span>Password</span>
            <input
              [(ngModel)]="password"
              name="password"
              type="password"
              [placeholder]="mode() === 'register' ? 'Minimum 8 characters' : 'Enter password'"
              required />
          </label>

          <button type="submit" class="primary-btn" [disabled]="loading()">
            {{ loading() ? 'Please wait...' : (mode() === 'login' ? 'Sign In' : 'Create Account') }}
          </button>
        </form>

        <div class="divider"><span>OR</span></div>

        <div class="google-section">
          <div #googleBtnContainer class="google-btn-wrap"></div>
          @if (!googleEnabled()) {
            <p class="google-hint">
              To enable 1-click Gmail Sign-In, set <code>GOOGLE_CLIENT_ID</code> in Render Environment Variables.
            </p>
          }
        </div>
      </div>
    </div>
  `,
  styles: [`
    .auth-shell {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1.5rem;
      background: linear-gradient(135deg, #0f172a 0%, #1e293b 55%, #0f172a 100%);
    }
    .auth-card {
      width: 100%;
      max-width: 420px;
      background: #ffffff;
      border-radius: 16px;
      padding: 2rem;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 0.85rem;
      margin-bottom: 1.5rem;
    }
    .brand-badge {
      width: 44px;
      height: 44px;
      border-radius: 12px;
      background: #0284c7;
      color: #ffffff;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 1.5rem;
      font-weight: 800;
    }
    .brand h1 { margin: 0; font-size: 1.45rem; color: #0f172a; }
    .brand p { margin: 0.15rem 0 0; font-size: 0.82rem; color: #64748b; }
    .mode-tabs {
      display: grid;
      grid-template-columns: 1fr 1fr;
      background: #f1f5f9;
      padding: 4px;
      border-radius: 10px;
      margin-bottom: 1.25rem;
    }
    .mode-tabs button {
      border: none;
      background: transparent;
      padding: 0.55rem;
      border-radius: 8px;
      font-weight: 700;
      color: #475569;
    }
    .mode-tabs button.active {
      background: #ffffff;
      color: #0f172a;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
    }
    .error-box {
      background: #fee2e2;
      color: #991b1b;
      padding: 0.65rem 0.85rem;
      border-radius: 8px;
      font-size: 0.85rem;
      font-weight: 600;
      margin-bottom: 1rem;
    }
    .auth-form {
      display: flex;
      flex-direction: column;
      gap: 0.9rem;
    }
    .auth-form label {
      display: flex;
      flex-direction: column;
      gap: 0.3rem;
      font-size: 0.84rem;
      font-weight: 600;
      color: #334155;
    }
    .auth-form input {
      padding: 0.68rem 0.85rem;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      font-size: 0.94rem;
    }
    .primary-btn {
      margin-top: 0.35rem;
      background: #0284c7;
      color: #ffffff;
      border: none;
      border-radius: 9px;
      padding: 0.78rem;
      font-size: 0.95rem;
      font-weight: 700;
    }
    .primary-btn:disabled { opacity: 0.6; cursor: not-allowed; }
    .divider {
      display: flex;
      align-items: center;
      text-align: center;
      margin: 1.25rem 0;
      color: #94a3b8;
      font-size: 0.78rem;
      font-weight: 700;
    }
    .divider::before, .divider::after {
      content: '';
      flex: 1;
      border-bottom: 1px solid #e2e8f0;
    }
    .divider span { padding: 0 0.75rem; }
    .google-section { display: flex; flex-direction: column; align-items: center; gap: 0.5rem; }
    .google-btn-wrap { display: flex; justify-content: center; width: 100%; min-height: 40px; }
    .google-hint {
      margin: 0;
      font-size: 0.78rem;
      color: #64748b;
      text-align: center;
      line-height: 1.4;
    }
    .google-hint code {
      background: #f1f5f9;
      padding: 0.1rem 0.35rem;
      border-radius: 4px;
      color: #0f172a;
    }
  `]
})
export class LoginComponent implements AfterViewInit {
  private auth = inject(AuthService);
  private router = inject(Router);
  private zone = inject(NgZone);

  @ViewChild('googleBtnContainer') googleBtnContainer?: ElementRef<HTMLDivElement>;

  mode = signal<'login' | 'register'>('login');
  loading = signal(false);
  error = signal<string | null>(null);
  googleEnabled = signal(false);

  name = '';
  email = '';
  password = '';

  constructor() {
    if (this.auth.isLoggedIn()) {
      this.router.navigateByUrl('/dashboard');
    }
  }

  async ngAfterViewInit(): Promise<void> {
    try {
      const cfg = await this.auth.getAuthConfig();
      if (cfg.googleClientId) {
        this.googleEnabled.set(true);
        this.initGoogleButton(cfg.googleClientId);
      }
    } catch {
      // Server might be waking up on Render free tier; email login still works
    }
  }

  private initGoogleButton(clientId: string, retries = 12): void {
    const gsi = window.google?.accounts?.id;
    const host = this.googleBtnContainer?.nativeElement;
    if (!gsi || !host) {
      if (retries > 0) {
        setTimeout(() => this.initGoogleButton(clientId, retries - 1), 300);
      }
      return;
    }

    gsi.initialize({
      client_id: clientId,
      callback: (response) => {
        this.zone.run(() => this.handleGoogleCredential(response.credential));
      }
    });

    gsi.renderButton(host, {
      theme: 'outline',
      size: 'large',
      width: 340,
      text: 'continue_with',
      shape: 'rectangular'
    });
  }

  private async handleGoogleCredential(credential: string): Promise<void> {
    this.error.set(null);
    this.loading.set(true);
    try {
      await this.auth.loginWithGoogle(credential);
      await this.router.navigateByUrl('/dashboard');
    } catch (err: any) {
      this.error.set(err?.error?.error || 'Google Sign-In failed.');
    } finally {
      this.loading.set(false);
    }
  }

  setMode(next: 'login' | 'register'): void {
    this.mode.set(next);
    this.error.set(null);
  }

  async submit(): Promise<void> {
    this.error.set(null);
    this.loading.set(true);
    try {
      if (this.mode() === 'register') {
        await this.auth.register(this.name.trim(), this.email.trim(), this.password);
      } else {
        await this.auth.login(this.email.trim(), this.password);
      }
      await this.router.navigateByUrl('/dashboard');
    } catch (err: any) {
      this.error.set(err?.error?.error || 'Authentication failed. Check your credentials or wait for server wake-up.');
    } finally {
      this.loading.set(false);
    }
  }
}
