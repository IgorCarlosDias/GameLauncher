import { useCallback, useMemo, useReducer } from "react";

const INITIAL = { power: false, inputs: false, keyboard: false, files: false, sideMenu: false };

function reducer(state, action) {
  if (!(action.name in state)) return state;
  const value = action.type === "open";
  return state[action.name] === value ? state : { ...state, [action.name]: value };
}

/** Estado unificado dos sheets/modais globais (energia, tela e áudio, teclado rápido, arquivos, menu lateral). */
export function useSheets() {
  const [state, dispatch] = useReducer(reducer, INITIAL);
  const open = useCallback((name) => dispatch({ type: "open", name }), []);
  const close = useCallback((name) => dispatch({ type: "close", name }), []);
  return useMemo(() => ({ ...state, open, close }), [state, open, close]);
}
