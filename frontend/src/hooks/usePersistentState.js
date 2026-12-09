import { useEffect, useState } from "react";

/**
 * useState persistido no localStorage (tolerante a contextos sem storage).
 * `validate` descarta valores antigos/inválidos e volta ao padrão.
 */
export function usePersistentState(key, initialValue, validate) {
  const [value, setValue] = useState(() => {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw === null) return initialValue;
      const parsed = JSON.parse(raw);
      return !validate || validate(parsed) ? parsed : initialValue;
    } catch {
      return initialValue;
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage indisponível: mantém apenas em memória */
    }
  }, [key, value]);

  return [value, setValue];
}
