import googleLogo from "../../assets/auth/google.png";
import steamLogo from "../../assets/auth/steam.png";

const LOGOS = {
  google: googleLogo,
  steam: steamLogo,
};

/** Logo do provedor de login (Google ou Steam) nos botões de autenticação. */
export default function ProviderIcon({ provider, size = 18 }) {
  const src = LOGOS[provider];
  if (!src) return null;
  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      className="provider-icon"
      draggable="false"
    />
  );
}
