import { inject, provideAppInitializer } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { provideRouter, RouteReuseStrategy, withInMemoryScrolling } from '@angular/router';
import { KeepAliveRouteReuseStrategy } from './app/core/keep-alive-route-reuse.strategy';
import { authInterceptor } from './app/core/auth.interceptor';
import { AuthService } from './app/core/auth.service';
import { AppComponent } from './app/app.component';
import { routes } from './app/app.routes';
bootstrapApplication(AppComponent, {
  providers: [
    provideHttpClient(withXhr(), withInterceptors([authInterceptor])),
    // A refresh keeps the user signed in: the saved session is restored before the first page.
    provideAppInitializer(() => inject(AuthService).restore()),
    { provide: RouteReuseStrategy, useExisting: KeepAliveRouteReuseStrategy },
    provideRouter(
      routes,
      withInMemoryScrolling({ anchorScrolling: 'enabled', scrollPositionRestoration: 'top' }),
    ),
  ],
}).catch(console.error);
