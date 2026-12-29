import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { AuthService } from './auth.service';
import { safeReturnUrl } from './guards';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [ReactiveFormsModule, MatButtonModule],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './login.component.html',
})
export class LoginComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  readonly error = signal('');
  readonly signingIn = signal(false);
  readonly form = new FormGroup({
    username: new FormControl('', { nonNullable: true }),
    password: new FormControl('', { nonNullable: true }),
  });
  async submit() {
    if (this.signingIn()) return;
    const { username, password } = this.form.getRawValue();
    this.signingIn.set(true);
    const result = await this.auth.login(username, password);
    this.signingIn.set(false);
    if (!result.ok) {
      this.error.set(result.error);
      return;
    }
    const asked = this.route.snapshot.queryParamMap.get('returnUrl');
    // The next person on a shared tab starts on their own home page, not where the last one was.
    const returnUrl = asked && this.auth.isSomeoneElsesPage(asked) ? null : asked;
    void this.router.navigateByUrl(safeReturnUrl(returnUrl, result.value.role));
  }
}
