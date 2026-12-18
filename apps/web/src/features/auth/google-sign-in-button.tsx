import { googleSignInIcon } from '../../assets/auth';
import { Button } from '../../ui/primitives/button';

export function GoogleSignInButton() {
  return (
    <Button
      className="auth-page-action w-full gap-2"
      onClick={() => window.location.assign('/auth/oidc/start')}
    >
      <img alt="" width="18" height="18" src={googleSignInIcon} />
      Sign in with Google
    </Button>
  );
}
