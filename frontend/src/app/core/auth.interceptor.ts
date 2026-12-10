import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, throwError } from 'rxjs';
import { AuthService, LOGOUT_URL, ME_URL } from './auth.service';

const LOGIN_URL = '/api/auth/login';

/** Adds the bearer token; an expired or revoked session (401) signs the user out. */
export const authInterceptor: HttpInterceptorFn = (request, next) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const token = auth.accessToken();
  const authorized = token
    ? request.clone({ setHeaders: { Authorization: 'Bearer ' + token } })
    : request;
  return next(authorized).pipe(
    catchError((error: unknown) => {
      const path = request.url.split('?')[0];
      if (
        error instanceof HttpErrorResponse &&
        error.status === 401 &&
        !path.endsWith(LOGIN_URL) &&
        // Sign-out has already ended the session and navigates on its own.
        !path.endsWith(LOGOUT_URL) &&
        // Restoring a session after a refresh runs before the first page opens; the guards
        // then send the user to sign in, keeping the page they refreshed as the return URL.
        !path.endsWith(ME_URL)
      ) {
        auth.logout();
        void router
          .navigate(['/login'], { queryParams: { returnUrl: router.url } })
          .then(() => auth.discardKeptPages());
      }
      return throwError(() => error);
    }),
  );
};
