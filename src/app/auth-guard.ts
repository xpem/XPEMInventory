import { CanActivateFn, Router } from '@angular/router';
import { inject, PLATFORM_ID } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { AuthService } from './services/auth.service';
import { map } from 'rxjs';

/**
 * Verifica a sessão localmente (cookie do token), sem esperar o backend, para não
 * travar a navegação a cada clique. Token expirado/inválido é tratado pelo
 * tokenInterceptor (refresh no 401 e, se falhar, redirect para o login).
 */
export const authGuard: CanActivateFn = (route, state) => {
  const authService = inject(AuthService);
  const router = inject(Router);
  const platformId = inject(PLATFORM_ID);

  // No SSR não há cookie nem API — deixa passar para o browser resolver
  if (!isPlatformBrowser(platformId)) return true;

  const signInTree = () =>
    router.createUrlTree(['user/signin'], { queryParams: { returnUrl: state.url } });

  if (authService.getToken()) {
    // Carrega nome/e-mail do usuário em segundo plano (não bloqueia a navegação)
    authService.ensureUserInfo();
    return true;
  }

  // Sem access token, mas com refresh token: tenta renovar antes de entrar
  if (authService.getRefreshToken()) {
    return authService.refreshSession().pipe(
      map((refreshed) => {
        if (refreshed) {
          authService.ensureUserInfo();
          return true;
        }
        return signInTree();
      }),
    );
  }

  authService.logout();
  return signInTree();
};
