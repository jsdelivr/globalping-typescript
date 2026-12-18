import { parseDeprecationHeader, parseLinkHeader, parseSunsetHeader } from '../utils.js';

export type WarningDetails = {
	audiences: ('developers' | 'users')[];
	deprecationDate: Date | null;
	sunsetDate: Date | null;
	documentationUrl: string | null;
	successorUrls: string[];
	title: string | null;
};

export type WarningHandler = (message: string, details: WarningDetails) => void;

const formatDate = (date: Date) => date.toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' });

const parseAudiences = (value?: string): WarningDetails['audiences'] => {
	const tokens = value?.toLowerCase().split(/\s+/);

	if (!tokens?.includes('users')) {
		return [ 'developers' ];
	}

	return tokens.includes('developers') ? [ 'developers', 'users' ] : [ 'users' ];
};

const groupWarningLinks = (header: string, baseUrl: string) => {
	const groups = [];
	const successorUrls = new Set<string>();
	let documentationUrl: string | undefined;
	let title = '';
	let audiences = parseAudiences();

	// Each deprecation or sunset link starts a group with the successors that follow it.
	for (const { url, relations, attributes } of parseLinkHeader(header, baseUrl)) {
		if (relations.includes('deprecation') || relations.includes('sunset')) {
			// Finish the previous group before starting a new one.
			if (documentationUrl !== undefined) {
				groups.push({ documentationUrl, title, audiences, successorUrls: [ ...successorUrls ] });
			}

			successorUrls.clear();
			documentationUrl = url;
			title = attributes.get('title')?.trim() ?? '';
			audiences = parseAudiences(attributes.get('audience'));
		}

		if (url && relations.includes('successor-version')) {
			successorUrls.add(url);
		}
	}

	// Finish the last group, or create a generic warning if there's no documentation link.
	groups.push({ documentationUrl: documentationUrl ?? '', title, audiences, successorUrls: [ ...successorUrls ] });
	return groups;
};

const formatWarning = (title: string, deprecationDate: Date | null, sunsetDate: Date | null) => {
	if (title) {
		const punctuation = /[.!?]$/.test(title) ? '' : '.';
		return title + punctuation + (sunsetDate ? ` Sunset: ${formatDate(sunsetDate)}.` : '');
	}

	const now = Date.now();
	let sunsetNotice = '';

	if (sunsetDate) {
		sunsetNotice = sunsetDate.getTime() <= now
			? `may become unavailable at any time. Sunset: ${formatDate(sunsetDate)}.`
			: `may become unavailable on ${formatDate(sunsetDate)}.`;
	}

	if (!deprecationDate) {
		return `Functionality used by this request ${sunsetNotice}`;
	}

	const isFutureDeprecation = deprecationDate.getTime() > now;
	const message = isFutureDeprecation
		? `This request uses functionality that will be deprecated on ${formatDate(deprecationDate)}`
		: 'This request uses deprecated functionality';

	return sunsetNotice ? `${message} ${isFutureDeprecation ? 'and' : 'that'} ${sunsetNotice}` : `${message}.`;
};

export const createWarningHandler = (onWarning: WarningHandler) => {
	const seenWarnings = new Set<string>();

	return (headers: Headers, operation: string, baseUrl: string) => {
		const deprecationDate = parseDeprecationHeader(headers.get('Deprecation'));
		const sunsetDate = parseSunsetHeader(headers.get('Sunset'));

		if (!deprecationDate && !sunsetDate) {
			return;
		}

		for (const { documentationUrl, title, audiences, successorUrls } of groupWarningLinks(headers.get('Link') ?? '', baseUrl)) {
			const warningKey = JSON.stringify([
				operation, deprecationDate, sunsetDate, documentationUrl, title, audiences, [ ...successorUrls ].sort(),
			]);

			if (seenWarnings.has(warningKey)) {
				continue;
			}

			seenWarnings.add(warningKey);

			let message = formatWarning(title, deprecationDate, sunsetDate);

			if (successorUrls.length === 1) {
				message += ` Use ${successorUrls[0]} instead.`;
			} else if (successorUrls.length > 1) {
				message += ` Use one of the following instead: ${successorUrls.join(', ')}.`;
			}

			if (documentationUrl) {
				message += ` See ${documentationUrl}`;
			}

			// A failing logger must never change the request result.
			void Promise.resolve().then(() => onWarning(`[Globalping] [${operation}] ${message}`, {
				audiences,
				deprecationDate: deprecationDate && new Date(deprecationDate),
				sunsetDate: sunsetDate && new Date(sunsetDate),
				documentationUrl: documentationUrl || null,
				successorUrls,
				title: title || null,
			})).catch(() => {});
		}
	};
};
