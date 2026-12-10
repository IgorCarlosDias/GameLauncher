namespace GameLauncher.Core.Services;

/// <summary>
/// Converte leituras periódicas do foco de digitação do PC em eventos de borda:
/// avisa o app só quando uma caixa de texto passa a ficar focada (ou muda de campo) e quando o foco sai,
/// para o celular abrir o teclado uma única vez por foco em vez de a cada leitura.
/// </summary>
public sealed class TextFocusEdgeDetector
{
    private bool _focused;
    private long _token;

    /// <summary>Retorna true (abrir teclado), false (foco saiu) ou null (sem mudança).</summary>
    public bool? Update(TextFocusState state)
    {
        if (state.Focused)
        {
            bool changed = !_focused || state.Token != _token;
            _focused = true;
            _token = state.Token;
            return changed ? true : null;
        }

        if (!_focused) return null;
        _focused = false;
        _token = 0;
        return false;
    }

    public void Reset()
    {
        _focused = false;
        _token = 0;
    }
}
