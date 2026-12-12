/**
A mistake in the config, the template or the values, which the CLI prints without a stack trace.
*/
export class BuildDotenvError extends Error {
    public override name = 'BuildDotenvError';
}
