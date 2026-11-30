import { Injectable, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';
import { UserProfile } from '../models/stock.models';

const TOKEN_KEY = 'aayamstocks_jwt';
const USER_KEY = 'aayamstocks_user';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private http = inject(HttpClient);
  private apiUrl = environment.apiUrl;

  private _token = signal<string | null>(localStorage.getItem(TOKEN_KEY));
  private _user = signal<UserProfile | null>(this.readStoredUser());

  readonly token = this._token.asReadonly();
  readonly user = this._user.asReadonly();
  readonly userId = computed(() => this._user()?.id || null);
  readonly isLoggedIn = computed(() => Boolean(this._token() && this._user()));

  private readStoredUser(): UserProfile | null {
    try {
      const raw = localStorage.getItem(USER_KEY);
      return raw ? (JSON.parse(raw) as UserProfile) : null;
    } catch {
      return null;
    }
  }

  private persistSession(token: string, user: UserProfile): void {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
    this._token.set(token);
    this._user.set(user);
  }

  async getAuthConfig(): Promise<{ googleClientId: string }> {
    return firstValueFrom(
      this.http.get<{ googleClientId: string }>(`${this.apiUrl}/api/auth/config`)
    );
  }

  async register(name: string, email: string, password: string): Promise<UserProfile> {
    const res = await firstValueFrom(
      this.http.post<{ token: string; user: UserProfile }>(`${this.apiUrl}/api/auth/register`, {
        name,
        email,
        password
      })
    );
    this.persistSession(res.token, res.user);
    return res.user;
  }

  async login(email: string, password: string): Promise<UserProfile> {
    const res = await firstValueFrom(
      this.http.post<{ token: string; user: UserProfile }>(`${this.apiUrl}/api/auth/login`, {
        email,
        password
      })
    );
    this.persistSession(res.token, res.user);
    return res.user;
  }

  async loginWithGoogle(credential: string): Promise<UserProfile> {
    const res = await firstValueFrom(
      this.http.post<{ token: string; user: UserProfile }>(`${this.apiUrl}/api/auth/google`, {
        credential
      })
    );
    this.persistSession(res.token, res.user);
    return res.user;
  }

  async restoreSession(): Promise<boolean> {
    if (!this._token()) return false;
    try {
      const res = await firstValueFrom(
        this.http.get<{ user: UserProfile }>(`${this.apiUrl}/api/auth/me`)
      );
      localStorage.setItem(USER_KEY, JSON.stringify(res.user));
      this._user.set(res.user);
      return true;
    } catch {
      this.logout();
      return false;
    }
  }

  logout(): void {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    this._token.set(null);
    this._user.set(null);
  }
}
