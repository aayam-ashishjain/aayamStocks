import { CanActivateFn, Router } from '@angular/router';
import { inject } from '@angular/core';
import { AuthService } from '../services/auth.service';

export const authGuard: CanActivateFn = async () => {
  const auth = inject(AuthService);
  const router = inject(Router);

  if (!auth.token()) {
    return router.createUrlTree(['/login']);
  }

  if (!auth.user()) {
    const ok = await auth.restoreSession();
    if (!ok) {
      return router.createUrlTree(['/login']);
    }
  }

  return true;
};
