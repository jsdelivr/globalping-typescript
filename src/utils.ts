type Link = {
	url: string;
	relations: string[];
	attributes: Map<string, string>;
};

export const parseDeprecationHeader = (header: string | null) => {
	const timestamp = header?.match(/^@(-?\d{1,15})(?:;|$)/)?.[1];

	if (!timestamp) {
		return null;
	}

	const date = new Date(Number(timestamp) * 1000);
	return Number.isNaN(date.getTime()) ? null : date;
};

export const parseSunsetHeader = (header: string | null) => {
	if (!header) {
		return null;
	}

	const date = new Date(header);
	return !Number.isNaN(date.getTime()) && date.toUTCString() === header ? date : null;
};

export const parseLinkHeader = (header: string, baseUrl: string) => {
	const links: Link[] = [];

	// Commas can also appear inside a URI or a quoted link parameter.
	for (const [ , target, params ] of header.matchAll(/<([^<>]+)>((?:[^",<]|"(?:[^"\\]|\\.)*")*)/g)) {
		let url = '';

		try {
			url = new URL(target!, baseUrl).href;
		} catch {
			// Keep the link's relations and title so it still starts its own warning group.
		}

		const attributes = new Map<string, string>();

		// Match every HTTP token name (RFC 9110 §5.6.2) so quoted extension values stay intact.
		for (const [ , name, quoted, token ] of params!.matchAll(/;\s*([\w!#$%&'*+.^`|~-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]+))/g)) {
			const parameterName = name!.toLowerCase();

			// Only the first rel and title count (RFC 8288 §§3.3 and 3.4.1).
			if (!attributes.has(parameterName)) {
				attributes.set(parameterName, quoted?.replace(/\\(.)/g, '$1') ?? token!);
			}
		}

		const relations = attributes.get('rel')?.toLowerCase().split(/\s+/) ?? [];
		links.push({ url, relations, attributes });
	}

	return links;
};

export const wait = async (ms: number, signal?: AbortSignal) => {
	await new Promise<void>((resolve, reject) => {
		signal?.throwIfAborted();

		const abortHandler = () => {
			clearTimeout(timeout);
			// eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- AbortSignal reasons can be any value.
			reject(signal?.reason);
		};

		const timeout = setTimeout(() => {
			signal?.removeEventListener('abort', abortHandler);
			resolve();
		}, ms);

		signal?.addEventListener('abort', abortHandler, { once: true });
	});
};
