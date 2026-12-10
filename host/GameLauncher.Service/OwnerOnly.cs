namespace GameLauncher.Service;

/// <summary>
/// Marca rotas que só o dono do PC usa (configurações, energia, envio de arquivos, importação de tempos,
/// edição de jogos e restauração/remoção de saves). Convidados ficam no controle remoto e na biblioteca.
/// Conferido pelo <see cref="SecurityMiddleware"/> depois da autenticação.
/// </summary>
public sealed class OwnerOnlyMetadata
{
    public static readonly OwnerOnlyMetadata Instance = new();
    private OwnerOnlyMetadata() { }
}

/// <summary>Limite de corpo maior que o padrão, só para as rotas que recebem arquivos.</summary>
public sealed class LargeBodyMetadata(long maxBytes)
{
    public long MaxBytes { get; } = maxBytes;
}

public static class EndpointSecurityExtensions
{
    public static TBuilder OwnerOnly<TBuilder>(this TBuilder builder) where TBuilder : IEndpointConventionBuilder
        => builder.WithMetadata(OwnerOnlyMetadata.Instance);

    public static TBuilder AllowLargeBody<TBuilder>(this TBuilder builder, long maxBytes) where TBuilder : IEndpointConventionBuilder
        => builder.WithMetadata(new LargeBodyMetadata(maxBytes));
}
