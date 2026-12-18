import { JSDOM } from 'jsdom';
import { assert } from 'chai';
import fetchMock from 'fetch-mock';
import { Globalping, ApiError, type WarningDetails } from '../../../src/index.js';
import type { TypedMeasurementRequest } from '../../../src/types.js';
import { type CreateMeasurementError, MeasurementStatus } from '../../../src/openapi-ts/index.js';

describe('Globalping', () => {
	before(() => {
		fetchMock.mockGlobal();
		const dom = new JSDOM('', { url: 'https://api.globalping.io' });
		global.location = dom.window.location;
	});

	afterEach(() => {
		fetchMock.removeRoutes();
		fetchMock.clearHistory();
	});

	after(() => {
		fetchMock.unmockGlobal();
	});

	describe('API warnings', () => {
		const Deprecation = '@1672531200';
		const Sunset = 'Tue, 01 Feb 2101 00:00:00 GMT';
		const pastSunset = 'Sat, 01 Feb 2025 00:00:00 GMT';
		const Link = '<https://globalping.io/guide>; rel="deprecation"';
		const sunsetLink = '<https://globalping.io/guide>; rel="sunset"';
		const deprecated = 'This request uses deprecated functionality';
		const sunset = 'may become unavailable on February 1, 2101.';
		const pastSunsetNotice = 'may become unavailable at any time. Sunset: February 1, 2025.';
		const details = ' See https://globalping.io/guide';

		for (const [ headers, message ] of [
			[{}, null ],
			[{ Link }, null ],
			[{ Link: sunsetLink }, null ],
			[{ Deprecation }, `${deprecated}.` ],
			[{ Deprecation: `${Deprecation}; reason="migration"` }, `${deprecated}.` ],
			[{ Deprecation: `${Deprecation}abc` }, null ],
			[{ Deprecation, Link }, `${deprecated}.${details}` ],
			[{ Deprecation, Link: sunsetLink }, `${deprecated}.${details}` ],
			[{ Sunset }, `Functionality used by this request ${sunset}` ],
			[{ Sunset, Link }, `Functionality used by this request ${sunset}${details}` ],
			[{ Sunset, Link: sunsetLink }, `Functionality used by this request ${sunset}${details}` ],
			[{ Deprecation, Sunset }, `${deprecated} that ${sunset}` ],
			[{ Deprecation, Sunset, Link }, `${deprecated} that ${sunset}${details}` ],
			[{ Sunset: pastSunset }, `Functionality used by this request ${pastSunsetNotice}` ],
			[{ Deprecation, Sunset: pastSunset, Link }, `${deprecated} that ${pastSunsetNotice}${details}` ],
			[{ Deprecation: 'true', Sunset: 'invalid', Link }, null ],
			[{ Deprecation, Sunset: 'invalid' }, `${deprecated}.` ],
			[{ Sunset: 'Monday, 01-Feb-27 00:00:00 GMT' }, null ],
			[{ Sunset: 'Mon Feb  1 00:00:00 2027' }, null ],
			[{ Deprecation: '@4102444800', Sunset: 'Invalid Date' }, 'This request uses functionality that will be deprecated on January 1, 2100.' ],
			[
				{ Deprecation: '@4102444800', Sunset: 'Sat, 01 Jan 2101 00:00:00 GMT' },
				'This request uses functionality that will be deprecated on January 1, 2100 and may become unavailable on January 1, 2101.',
			],
			[{ Deprecation, Link: `${Link}, <https://globalping.io/new>; rel=successor-version` }, `${deprecated}. Use https://globalping.io/new instead.${details}` ],
			[{ Deprecation, Link: '<https://globalping.io/new>; rel=successor-version' }, `${deprecated}. Use https://globalping.io/new instead.` ],
			[{ Deprecation, Link: '<guide>; rel=deprecation, <https://[>; rel=successor-version' }, `${deprecated}. See https://api.globalping.io/v1/guide` ],
			[{ Deprecation, Link: `<https://globalping.io/new>; rel=successor-version, ${Link}` }, `${deprecated}.${details}` ],
			[{ Deprecation, Link: `${Link}; REL=next` }, `${deprecated}.${details}` ],
			[{ Deprecation, Link: `${Link}; title="First"; TITLE="Second"` }, `First.${details}` ],
			[{ Deprecation, Link: '<https://example.com/spec>; rel=service-doc; x.note="text; rel=deprecation; more"' }, `${deprecated}.` ],
			[{ Deprecation, Link: `${Link}; x.note="text; title=Wrong; more"` }, `${deprecated}.${details}` ],
		] as const) {
			it(`handles ${JSON.stringify(headers)}`, async () => {
				const warnings: string[] = [];
				const client = new Globalping({ onWarning: message => warnings.push(message) });
				fetchMock.post('/v1/measurements', { status: 202, headers, body: { id: '123', probesCount: 1 } });

				const result = await client.createMeasurement({ type: 'ping', target: 'example.com' });
				assert.isTrue(result.ok);
				assert.deepEqual(warnings, message ? [ `[Globalping] [POST /v1/measurements] ${message}` ] : []);
			});
		}

		it('exposes warning details without changing the message', async () => {
			const warnings: [string, WarningDetails][] = [];
			const client = new Globalping({ onWarning: (message, info) => warnings.push([ message, info ]) });
			const links = `${Link}; title="Sign in"; audience="developers users", </v2/probes>; rel=successor-version`;
			fetchMock.get('/v1/probes', { headers: { Deprecation, Sunset, Link: links }, body: [] });
			await client.listProbes();

			assert.deepEqual(warnings, [ [
				`[Globalping] [GET /v1/probes] Sign in. Sunset: February 1, 2101. Use https://api.globalping.io/v2/probes instead.${details}`,
				{
					audiences: [ 'developers', 'users' ],
					deprecationDate: new Date('2023-01-01'),
					sunsetDate: new Date(Sunset),
					documentationUrl: 'https://globalping.io/guide',
					successorUrls: [ 'https://api.globalping.io/v2/probes' ],
					title: 'Sign in',
				},
			] ]);
		});

		for (const [ headers, deprecationDate, sunsetDate ] of [
			[{ Deprecation }, new Date('2023-01-01'), null ],
			[{ Sunset }, null, new Date(Sunset) ],
		] as const) {
			it(`defaults to developers and reports only the supplied date for ${JSON.stringify(headers)}`, async () => {
				const warnings: WarningDetails[] = [];
				const client = new Globalping({ onWarning: (_, info) => warnings.push(info) });
				fetchMock.get('/v1/probes', { headers, body: [] });
				await client.listProbes();

				assert.deepEqual(warnings, [{
					audiences: [ 'developers' ],
					deprecationDate,
					sunsetDate,
					documentationUrl: null,
					successorUrls: [],
					title: null,
				}]);
			});
		}

		it('deduplicates equivalent audiences and keeps distinct audiences per link', async () => {
			const audiences: WarningDetails['audiences'][] = [];
			const client = new Globalping({ onWarning: (_, info) => audiences.push(info.audiences) });

			for (const [ links, expected ] of [
				[ `${Link}; audience="users developers users", ${sunsetLink}; audience="developers users"`, [ [ 'developers', 'users' ] ] ],
				[ `${Link}; AUDIENCE="DEVELOPERS  USERS other"`, [] ],
				[ `${Link}; audience=users, ${sunsetLink}; audience=unknown`, [ [ 'users' ], [ 'developers' ] ] ],
				[ `${Link}; title="Another warning"`, [ [ 'developers' ] ] ],
				[ `${Link}, ${sunsetLink}; audience=developers`, [] ],
			] satisfies [string, typeof audiences][]) {
				audiences.length = 0;
				fetchMock.getOnce('/v1/probes', { headers: { Deprecation, Link: links }, body: [] });
				await client.listProbes();
				assert.deepEqual(audiences, expected);
			}
		});

		it('resolves warning links against the final response URL after a redirect', async () => {
			const warnings: string[] = [];
			const client = new Globalping({ onWarning: message => warnings.push(message) });
			const links = '<../guide>; rel=sunset, </v3/probes>; rel=successor-version, <https://example.com/v3/probes>; rel=successor-version';
			fetchMock.get('/v1/probes', { redirectUrl: 'https://example.com/v2/probes', headers: { Sunset, Link: links }, body: [] });

			await client.listProbes();

			assert.deepEqual(warnings, [
				`[Globalping] [GET /v1/probes] Functionality used by this request ${sunset} Use https://example.com/v3/probes instead. See https://example.com/guide`,
			]);
		});

		it('keeps separate warnings when a documentation URL is invalid', async () => {
			const warnings: string[] = [];
			const client = new Globalping({ onWarning: message => warnings.push(message) });
			const links = `<https://[>; rel=deprecation; title="First", </new>; rel=successor-version, ${Link}; title="Second"`;
			fetchMock.get('/v1/probes', { headers: { Deprecation, Link: links }, body: [] });

			await client.listProbes();

			assert.deepEqual(warnings, [
				'[Globalping] [GET /v1/probes] First. Use https://api.globalping.io/new instead.',
				`[Globalping] [GET /v1/probes] Second.${details}`,
			]);
		});

		it('deduplicates across measurement IDs per client and reports changes to the title or deadline', async () => {
			const warnings: string[] = [];
			const onWarning = (message: string) => warnings.push(message);
			const client = new Globalping({ onWarning });
			const link = (title: string) => `<https://example.com>; rel="service-desc", <https://globalping.io/guide>; title="${title}"; rel="deprecation"; type="text/html"`;

			for (const [ id, title, deadline ] of [
				[ '1', 'Sign in, please', pastSunset ],
				[ '2', 'Sign in, please', pastSunset ],
				[ '3', 'Use a token.', pastSunset ],
				[ '4', 'Use a token.', 'Mon, 01 Mar 2027 00:00:00 GMT' ],
			] as const) {
				fetchMock.get(`/v1/measurements/${id}`, { headers: { Deprecation, Sunset: deadline, Link: link(title) }, body: { id } });
				await client.getMeasurement(id);
			}

			await new Globalping({ onWarning }).getMeasurement('1');

			const prefix = '[Globalping] [GET /v1/measurements/{id}]';
			assert.deepEqual(warnings, [
				`${prefix} Sign in, please. Sunset: February 1, 2025.${details}`,
				`${prefix} Use a token. Sunset: February 1, 2025.${details}`,
				`${prefix} Use a token. Sunset: March 1, 2027.${details}`,
				`${prefix} Sign in, please. Sunset: February 1, 2025.${details}`,
			]);
		});

		it('reports distinct titles from the same response and ignores unrelated links', async () => {
			const warnings: string[] = [];
			const client = new Globalping({ onWarning: message => warnings.push(message) });
			const links = `${Link}; title="First", ${Link}; title="Second", <https://example.com>; rel="service-doc"`;
			fetchMock.get('/v1/probes', { headers: { Deprecation, Link: links }, body: [] });

			await client.listProbes();
			assert.deepEqual(warnings, [ `[Globalping] [GET /v1/probes] First.${details}`, `[Globalping] [GET /v1/probes] Second.${details}` ]);
		});

		it('groups successors with the preceding deprecation or sunset link and only repeats the changed warning', async () => {
			const warnings: string[] = [];
			const client = new Globalping({ onWarning: message => warnings.push(message) });
			const first = `${Link}; title="First"`;
			const second = '<https://globalping.io/other>; rel="sunset"; title="Second"';
			const a = '<https://example.com/a>; rel="successor-version"';
			const b = '<https://example.com/b>; rel="successor-version"';
			const c = '<https://example.com/c>; rel="successor-version"';

			for (const successors of [ [ b, a, b ], [ a, b ], [ b, b ], [] ]) {
				const headers = { Deprecation, Link: [ first, ...successors, second, c ].join(', ') };
				fetchMock.getOnce('/v1/probes', { headers, body: [] });
				await client.listProbes();
			}

			const prefix = '[Globalping] [GET /v1/probes]';
			const alternatives = 'Use one of the following instead: https://example.com/b, https://example.com/a.';
			assert.deepEqual(warnings, [
				`${prefix} First. ${alternatives}${details}`,
				`${prefix} Second. Use https://example.com/c instead. See https://globalping.io/other`,
				`${prefix} First. Use https://example.com/b instead.${details}`,
				`${prefix} First.${details}`,
			]);
		});

		it('warns by default and allows disabling warnings', async () => {
			const warnings: unknown[][] = [];
			const client = new Globalping();
			const warn = console.warn;
			console.warn = (...args) => warnings.push(args);

			try {
				fetchMock.get('/v1/probes', { headers: { Deprecation }, body: [] });
				fetchMock.get('/v1/limits', { headers: { Deprecation }, body: {} });
				await client.listProbes();
				await client.getLimits();
				await new Globalping({ onWarning: false }).listProbes();

				assert.deepEqual(warnings, [
					[ `[Globalping] [GET /v1/probes] ${deprecated}.` ],
					[ `[Globalping] [GET /v1/limits] ${deprecated}.` ],
				]);
			} finally {
				console.warn = warn;
			}
		});

		for (const asyncFailure of [ false, true ]) {
			it(`preserves API errors when the warning handler ${asyncFailure ? 'rejects' : 'throws'}`, async () => {
				const rejections: unknown[] = [];
				const onRejection = (error: unknown) => rejections.push(error);
				let called = false;
				const client = new Globalping({
					onWarning: () => {
						called = true;
						const error = new Error('Logger failed');

						if (asyncFailure) {
							return Promise.reject(error);
						}

						throw error;
					},
				});

				fetchMock.get('/v1/measurements/123', { status: 404, headers: { Deprecation }, body: { error: { type: 'not_found' } } });
				process.on('unhandledRejection', onRejection);

				try {
					const result = await client.getMeasurement('123');
					await new Promise(resolve => setImmediate(resolve));
					assert.isTrue(called);
					assert.isFalse(result.ok);
					assert.equal(result.response.status, 404);
					assert.isEmpty(rejections);
				} finally {
					process.off('unhandledRejection', onRejection);
				}
			});
		}
	});

	describe('throwApiErrors: false', () => {
		const globalping = new Globalping({ throwApiErrors: false });

		describe('createMeasurement', () => {
			it('should create a measurement', async () => {
				const mockResponse = {
					status: 202,
					body: {
						id: '123',
						probesCount: 1,
					},
				};

				fetchMock.post('/v1/measurements', mockResponse);

				const measurement: TypedMeasurementRequest = {
					type: 'ping',
					target: 'example.com',
				};

				const result = await globalping.createMeasurement(measurement);

				if (result.ok) {
					assert.equal(result.data.id, mockResponse.body.id);
					assert.equal(result.data.probesCount, mockResponse.body.probesCount);
				}

				Globalping.assertHttpStatus(202, result);
				assert.equal(result.data.id, mockResponse.body.id);
				assert.equal(result.data.probesCount, mockResponse.body.probesCount);

				assert.ok(result.ok);
			});

			it('should return a validation error', async () => {
				const mockResponse = {
					status: 400,
					body: {
						error: {
							type: 'validation_error',
							message: 'Parameter validation failed.',
							params: {
								limit: '"limit" must be less than or equal to 500',
							},
						},
						links: {
							documentation: 'https://globalping.io/docs/api.globalping.io#post-/v1/measurements',
						},
					},
				} as const;

				fetchMock.post('/v1/measurements', mockResponse);

				const measurement: TypedMeasurementRequest = {
					type: 'ping',
					target: 'example.com',
					limit: 1000,
				};

				const result = await globalping.createMeasurement(measurement);
				const resultHasExpectedStatus = Globalping.isHttpStatus(mockResponse.status, result);

				if (!result.ok) {
					assert.equal(result.data.error.type, mockResponse.body.error.type);
					assert.equal(result.data.error.message, mockResponse.body.error.message);
				}

				if (resultHasExpectedStatus) {
					assert.equal(result.data.error.type, mockResponse.body.error.type);
					assert.equal(result.data.error.message, mockResponse.body.error.message);
					assert.equal(result.data.error.params?.limit, mockResponse.body.error.params.limit);
				}

				assert.ok(!result.ok);
				assert.ok(resultHasExpectedStatus);
			});

			it('should return a no probes found error', async () => {
				const mockResponse = {
					status: 422,
					body: {
						error: {
							type: 'no_probes_found',
							message: 'No matching IPv4 probes available.',
						},
						links: {
							documentation: 'https://globalping.io/docs/api.globalping.io#post-/v1/measurements',
						},
					},
				} as const;

				fetchMock.post('/v1/measurements', mockResponse);

				const measurement: TypedMeasurementRequest = {
					type: 'ping',
					target: 'example.com',
					locations: 'some-non-existent-measurement-id',
				};

				const result = await globalping.createMeasurement(measurement);
				const resultHasExpectedStatus = Globalping.isHttpStatus(mockResponse.status, result);

				if (!result.ok) {
					assert.equal(result.data.error.type, mockResponse.body.error.type);
					assert.equal(result.data.error.message, mockResponse.body.error.message);
				}

				if (resultHasExpectedStatus) {
					assert.equal(result.data.error.type, mockResponse.body.error.type);
					assert.equal(result.data.error.message, mockResponse.body.error.message);
				}

				assert.ok(!result.ok);
				assert.ok(resultHasExpectedStatus);
			});

			it('should return a too many probes error', async () => {
				const mockResponse = {
					status: 429,
					body: {
						error: {
							type: 'too_many_probes',
							message: 'Too Many Probes Requested',
						},
						links: {
							documentation: 'https://globalping.io/docs/api.globalping.io#post-/v1/measurements',
						},
					},
				} as const;

				fetchMock.post('/v1/measurements', mockResponse);

				const measurement: TypedMeasurementRequest = {
					type: 'ping',
					target: 'example.com',
				};

				const result = await globalping.createMeasurement(measurement);
				const resultHasExpectedStatus = Globalping.isHttpStatus(mockResponse.status, result);

				if (!result.ok) {
					assert.equal(result.data.error.type, mockResponse.body.error.type);
					assert.equal(result.data.error.message, mockResponse.body.error.message);
				}

				if (resultHasExpectedStatus) {
					assert.equal(result.data.error.type, mockResponse.body.error.type);
					assert.equal(result.data.error.message, mockResponse.body.error.message);
				}

				assert.ok(!result.ok);
				assert.ok(resultHasExpectedStatus);
			});
		});

		describe('getMeasurement', () => {
			it('should get a measurement', async () => {
				const mockResponse = {
					status: 200,
					body: {
						id: '123',
						type: 'ping',
						target: 'example.com',
						status: MeasurementStatus.IN_PROGRESS,
						createdAt: new Date().toISOString(),
						updatedAt: new Date().toISOString(),
						probesCount: 1,
						results: [],
					},
				} as const;

				fetchMock.get('/v1/measurements/123', mockResponse);

				const result = await globalping.getMeasurement('123');
				const resultHasExpectedStatus = Globalping.isHttpStatus(mockResponse.status, result);

				if (result.ok) {
					assert.equal(result.data.id, mockResponse.body.id);
					assert.deepOwnInclude(result.data, mockResponse.body);
					Globalping.assertMeasurementType('ping', result.data);
					assert.equal(result.data.measurementOptions?.packets, undefined);
				}

				if (resultHasExpectedStatus) {
					Globalping.assertMeasurementType('ping', result.data);
					assert.equal(result.data.id, mockResponse.body.id);
					assert.deepOwnInclude(result.data, mockResponse.body);
					assert.equal(result.data.measurementOptions?.packets, undefined);
				}

				assert.ok(result.ok);
				assert.ok(resultHasExpectedStatus);
			});

			it('should return a not found error', async () => {
				const mockResponse = {
					status: 404,
					body: {
						error: {
							type: 'not_found',
							message: 'Couldn\'t find the requested item.',
						},
					},
				} as const;

				fetchMock.get('/v1/measurements/123', mockResponse);

				const result = await globalping.getMeasurement('123');
				const resultHasExpectedStatus = Globalping.isHttpStatus(mockResponse.status, result);

				if (!result.ok) {
					assert.equal(result.data.error.type, mockResponse.body.error.type);
					assert.deepOwnInclude(result.data, mockResponse.body);
				}

				if (resultHasExpectedStatus) {
					assert.equal(result.data.error.type, mockResponse.body.error.type);
					assert.deepOwnInclude(result.data, mockResponse.body);
				}

				assert.ok(!result.ok);
				assert.ok(resultHasExpectedStatus);
			});

			it('should return a too many requests error', async () => {
				const mockResponse = {
					status: 429,
					body: {
						error: {
							type: 'too_many_requests',
							message: 'Too many requests. Please retry in 4 seconds.',
						},
					},
				} as const;

				fetchMock.get('/v1/measurements/123', mockResponse);

				const result = await globalping.getMeasurement('123');
				const resultHasExpectedStatus = Globalping.isHttpStatus(mockResponse.status, result);

				if (!result.ok) {
					assert.equal(result.data.error.type, mockResponse.body.error.type);
					assert.deepOwnInclude(result.data, mockResponse.body);
				}

				if (resultHasExpectedStatus) {
					assert.equal(result.data.error.type, mockResponse.body.error.type);
					assert.deepOwnInclude(result.data, mockResponse.body);
				}

				assert.ok(!result.ok);
				assert.ok(resultHasExpectedStatus);
			});
		});

		describe('awaitMeasurement', () => {
			it('should wait for measurement completion', async () => {
				const inProgressResponse = {
					status: 200,
					headers: {
						etag: '123',
					},
					body: {
						id: '123',
						type: 'ping',
						target: 'example.com',
						status: MeasurementStatus.IN_PROGRESS,
						createdAt: new Date().toISOString(),
						updatedAt: new Date().toISOString(),
						probesCount: 1,
						results: [],
					},
				};

				const finishedResponse = {
					status: 200,
					body: {
						...inProgressResponse.body,
						status: MeasurementStatus.FINISHED,
					},
				} as const;

				fetchMock
					.get('/v1/measurements/123', inProgressResponse, { repeat: 2 })
					.get('/v1/measurements/123', 304, { repeat: 2 })
					.getOnce('/v1/measurements/123', finishedResponse);

				const result = await globalping.awaitMeasurement('123');
				const resultHasExpectedStatus = Globalping.isHttpStatus(finishedResponse.status, result);

				if (result.ok) {
					assert.equal(result.data.id, finishedResponse.body.id);
					assert.deepOwnInclude(result.data, finishedResponse.body);
				}

				if (resultHasExpectedStatus) {
					assert.equal(result.data.id, finishedResponse.body.id);
					assert.deepOwnInclude(result.data, finishedResponse.body);
				}

				assert.ok(result.ok);
				assert.ok(resultHasExpectedStatus);
			});

			it('should time out after 45 seconds by default', async () => {
				const originalDateNow = Date.now;
				let requestCount = 0;
				let now = 0;

				Date.now = () => now;

				fetchMock.get('/v1/measurements/123', () => {
					requestCount++;

					now = requestCount === 1 ? 45000 : 45001;

					return {
						status: 200,
						body: {
							id: '123',
							type: 'ping',
							target: 'example.com',
							status: MeasurementStatus.IN_PROGRESS,
							createdAt: new Date().toISOString(),
							updatedAt: new Date().toISOString(),
							probesCount: 1,
							results: [],
						},
					};
				});

				try {
					await globalping.awaitMeasurement('123');
					assert.fail('Expected an error to be thrown.');
				} catch (error) {
					assert.instanceOf(error, Error);
					assert.equal(error.message, 'Timed out waiting for measurement 123 to finish.');
					assert.equal(requestCount, 2);
				} finally {
					Date.now = originalDateNow;
				}
			});

			it('should add 10 seconds to the timeout from the first response', async () => {
				const originalDateNow = Date.now;
				let requestCount = 0;
				let now = 0;

				Date.now = () => now;

				fetchMock.get('/v1/measurements/123', () => {
					requestCount++;

					now = requestCount === 1 ? 15001 : 60001;

					return {
						status: 200,
						body: {
							id: '123',
							type: 'ping',
							target: 'example.com',
							status: MeasurementStatus.IN_PROGRESS,
							createdAt: new Date().toISOString(),
							updatedAt: new Date().toISOString(),
							probesCount: 1,
							results: [],
							timeout: 5,
						},
					};
				});

				try {
					await globalping.awaitMeasurement('123');
					assert.fail('Expected an error to be thrown.');
				} catch (error) {
					assert.instanceOf(error, Error);
					assert.equal(error.message, 'Timed out waiting for measurement 123 to finish.');
					assert.equal(requestCount, 1);
				} finally {
					Date.now = originalDateNow;
				}
			});

			it('should abort while waiting before the next poll', async () => {
				const abortController = new AbortController();
				const abortReason = new Error('Stopped awaiting measurement.');
				const inProgressResponse = {
					status: 200,
					body: {
						id: '123',
						type: 'ping',
						target: 'example.com',
						status: MeasurementStatus.IN_PROGRESS,
						createdAt: new Date().toISOString(),
						updatedAt: new Date().toISOString(),
						probesCount: 1,
						results: [],
					},
				};

				fetchMock
					.getOnce('/v1/measurements/123', inProgressResponse)
					.getOnce('/v1/measurements/123', {
						...inProgressResponse,
						body: {
							...inProgressResponse.body,
							status: MeasurementStatus.FINISHED,
						},
					});

				setTimeout(() => abortController.abort(abortReason), 10);

				try {
					await globalping.awaitMeasurement('123', { signal: abortController.signal });
					assert.fail('Expected an error to be thrown.');
				} catch (error) {
					assert.strictEqual(error, abortReason);
				}
			});

			it('should preserve non-Error request failures', async () => {
				const requestError = { message: 'Request failed.' };

				fetchMock.get('/v1/measurements/123', () => {
					throw requestError;
				});

				try {
					await globalping.awaitMeasurement('123');
					assert.fail('Expected an error to be thrown.');
				} catch (error) {
					assert.strictEqual(error, requestError);
				}
			});
		});

		describe('listProbes', () => {
			it('should list probes', async () => {
				const mockResponse = {
					status: 200,
					body: [{
						version: '1.0.0',
					}],
				} as const;

				fetchMock.get('/v1/probes', mockResponse);

				const result = await globalping.listProbes();
				const resultHasExpectedStatus = Globalping.isHttpStatus(mockResponse.status, result);

				if (result.ok) {
					assert.equal(result.data.length, 1);
					assert.deepOwnInclude(result.data.at(0), mockResponse.body.at(0));
				}

				if (resultHasExpectedStatus) {
					assert.equal(result.data.length, 1);
					assert.deepOwnInclude(result.data.at(0), mockResponse.body.at(0));
				}

				assert.ok(result.ok);
				assert.ok(resultHasExpectedStatus);
			});
		});

		describe('getLimits', () => {
			it('should get limits', async () => {
				const mockResponse = {
					status: 200,
					body: {
						rateLimit: {
							measurements: {
								create: {
									type: 'ip',
									limit: 100,
									remaining: 95,
									reset: 3599,
								},
							},
						},
					},
				} as const;

				fetchMock.get('/v1/limits', mockResponse);

				const result = await globalping.getLimits();
				const resultHasExpectedStatus = Globalping.isHttpStatus(mockResponse.status, result);

				if (result.ok) {
					assert.equal(result.data.rateLimit.measurements.create.type, 'ip');
					assert.deepOwnInclude(result.data, mockResponse.body);
				}

				if (resultHasExpectedStatus) {
					assert.equal(result.data.rateLimit.measurements.create.type, 'ip');
					assert.deepOwnInclude(result.data, mockResponse.body);
				}

				assert.ok(result.ok);
				assert.ok(resultHasExpectedStatus);
			});

			it('should preserve response parsing errors', async () => {
				fetchMock.get('/v1/limits', {
					status: 200,
					body: '{',
					headers: {
						'Content-Type': 'application/json',
					},
				});

				try {
					await globalping.getLimits();
					assert.fail('Expected an error to be thrown.');
				} catch (error) {
					assert.instanceOf(error, SyntaxError);
				}
			});
		});

		describe('misc', () => {
			it('should send the configured user agent', async () => {
				const mockResponse1 = {
					status: 200,
					body: [{
						version: '1.0.0',
					}],
				} as const;

				const mockResponse2 = {
					status: 200,
					body: [{
						version: '2.0.0',
					}],
				} as const;

				const mockResponse3 = {
					status: 200,
					body: [{
						version: '3.0.0',
					}],
				} as const;

				fetchMock.get(({ request }) => !!request?.headers?.get('User-Agent')?.includes('globalping-typescript'), mockResponse1);
				fetchMock.get(({ request }) => request?.headers?.get('User-Agent') === 'xx', mockResponse2);
				fetchMock.get(() => true, mockResponse3);

				const result1 = await globalping.listProbes();
				const result2 = await new Globalping({ userAgent: 'xx' }).listProbes();
				const result3 = await new Globalping({ userAgent: 'yy' }).listProbes();

				assert.equal(result1.data.at(0)?.version, '1.0.0');
				assert.equal(result2.data.at(0)?.version, '2.0.0');
				assert.equal(result3.data.at(0)?.version, '3.0.0');
			});

			it('should only send the configured auth token to authenticated operations', async () => {
				const measurementResponse = {
					status: 200,
					body: {
						id: '123',
						type: 'ping',
						target: 'example.com',
						status: MeasurementStatus.FINISHED,
						createdAt: new Date().toISOString(),
						updatedAt: new Date().toISOString(),
						probesCount: 1,
						results: [],
					},
				} as const;

				fetchMock
					.post('/v1/measurements', {
						status: 202,
						body: {
							id: '123',
							probesCount: 1,
						},
					})
					.get('/v1/measurements/123', measurementResponse, { repeat: 2 })
					.get('/v1/probes', {
						status: 200,
						body: [],
					})
					.get('/v1/limits', {
						status: 200,
						body: {
							rateLimit: {
								measurements: {
									create: {
										type: 'user',
										limit: 100,
										remaining: 95,
										reset: 3599,
									},
								},
							},
						},
					});

				const authenticatedGlobalping = new Globalping({ auth: 'xx' });
				await authenticatedGlobalping.createMeasurement({ type: 'ping', target: 'example.com' });
				await authenticatedGlobalping.getMeasurement('123');
				await authenticatedGlobalping.awaitMeasurement('123');
				await authenticatedGlobalping.listProbes();
				await authenticatedGlobalping.getLimits();

				const requests = fetchMock.callHistory.calls().map(({ request }) => ({
					method: request?.method,
					path: request === undefined ? undefined : new URL(request.url).pathname,
					authorization: request?.headers.get('Authorization'),
				}));

				assert.deepEqual(requests, [
					{ method: 'POST', path: '/v1/measurements', authorization: 'Bearer xx' },
					{ method: 'GET', path: '/v1/measurements/123', authorization: null },
					{ method: 'GET', path: '/v1/measurements/123', authorization: null },
					{ method: 'GET', path: '/v1/probes', authorization: null },
					{ method: 'GET', path: '/v1/limits', authorization: 'Bearer xx' },
				]);
			});

			it('should respect the configured timeout', async () => {
				const mockResponse = {
					status: 200,
					body: [{
						version: '1.0.0',
					}],
				} as const;

				fetchMock.get(() => true, mockResponse, {
					delay: 100,
				});

				try {
					await new Globalping({ timeout: 50 }).listProbes();
					assert.fail('Expected an error to be thrown.');
				} catch (error) {
					assert.instanceOf(error, DOMException);
					assert.oneOf(error.name, [ 'AbortError', 'TimeoutError' ]);
				}
			});
		});
	});

	describe('throwApiErrors: true', () => {
		const globalping = new Globalping({ throwApiErrors: true });

		describe('createMeasurement', () => {
			it('should create a measurement', async () => {
				const mockResponse = {
					status: 202,
					body: {
						id: '123',
						probesCount: 1,
					},
				};

				fetchMock.post('/v1/measurements', mockResponse);

				const measurement: TypedMeasurementRequest = {
					type: 'ping',
					target: 'example.com',
				};

				const result = await globalping.createMeasurement(measurement);

				assert.equal(result.data.id, mockResponse.body.id);
				assert.equal(result.data.probesCount, mockResponse.body.probesCount);

				assert.ok(result.ok);
			});

			it('should return a validation error', async () => {
				const mockResponse = {
					status: 400,
					body: {
						error: {
							type: 'validation_error',
							message: 'Parameter validation failed.',
							params: {
								limit: '"limit" must be less than or equal to 500',
							},
						},
						links: {
							documentation: 'https://globalping.io/docs/api.globalping.io#post-/v1/measurements',
						},
					},
				} as const;

				fetchMock.post('/v1/measurements', mockResponse);

				const measurement: TypedMeasurementRequest = {
					type: 'ping',
					target: 'example.com',
					limit: 1000,
				};

				try {
					await globalping.createMeasurement(measurement);
					assert.fail('Expected an error to be thrown.');
				} catch (error) {
					assert.instanceOf(error, ApiError<CreateMeasurementError>);
					assert.equal(error.data.error.type, mockResponse.body.error.type);
					assert.equal(error.data.error.message, mockResponse.body.error.message);
				}
			});
		});

		describe('getMeasurement', () => {
			it('should get a measurement', async () => {
				const mockResponse = {
					status: 200,
					body: {
						id: '123',
						type: 'ping',
						target: 'example.com',
						status: MeasurementStatus.IN_PROGRESS,
						createdAt: new Date().toISOString(),
						updatedAt: new Date().toISOString(),
						probesCount: 1,
						results: [],
					},
				} as const;

				fetchMock.get('/v1/measurements/123', mockResponse);

				const result = await globalping.getMeasurement('123');

				assert.equal(result.data.id, mockResponse.body.id);
				assert.deepOwnInclude(result.data, mockResponse.body);

				assert.ok(result.ok);
			});

			it('should get a ping measurement with the exact type', async () => {
				const mockResponse = {
					status: 200,
					body: {
						id: '123',
						type: 'ping',
						target: 'example.com',
						status: MeasurementStatus.IN_PROGRESS,
						createdAt: new Date().toISOString(),
						updatedAt: new Date().toISOString(),
						probesCount: 1,
						results: [],
					},
				} as const;

				fetchMock.get('/v1/measurements/123', mockResponse);

				const result = await globalping.getMeasurement('123');
				Globalping.assertMeasurementType('ping', result.data);

				assert.equal(result.data.id, mockResponse.body.id);
				assert.equal(result.data.measurementOptions?.packets, undefined);
				assert.deepOwnInclude(result.data, mockResponse.body);

				assert.ok(result.ok);
			});

			it('should return a not found error', async () => {
				const mockResponse = {
					status: 404,
					body: {
						error: {
							type: 'not_found',
							message: 'Couldn\'t find the requested item.',
						},
					},
				} as const;

				fetchMock.get('/v1/measurements/123', mockResponse);

				try {
					await globalping.getMeasurement('123');
					assert.fail('Expected an error to be thrown.');
				} catch (error) {
					assert.instanceOf(error, ApiError<CreateMeasurementError>);
					assert.equal(error.data.error.type, mockResponse.body.error.type);
					assert.equal(error.data.error.message, mockResponse.body.error.message);
				}
			});
		});

		describe('awaitMeasurement', () => {
			it('should wait for measurement completion', async () => {
				const inProgressResponse = {
					status: 200,
					body: {
						id: '123',
						type: 'ping',
						target: 'example.com',
						status: MeasurementStatus.IN_PROGRESS,
						createdAt: new Date().toISOString(),
						updatedAt: new Date().toISOString(),
						probesCount: 1,
						results: [],
					},
				};

				const finishedResponse = {
					status: 200,
					body: {
						...inProgressResponse.body,
						status: MeasurementStatus.FINISHED,
					},
				} as const;

				fetchMock
					.get('/v1/measurements/123', inProgressResponse, { repeat: 2 })
					.get('/v1/measurements/123', finishedResponse);

				const result = await globalping.awaitMeasurement('123');

				assert.equal(result.data.id, finishedResponse.body.id);
				assert.deepOwnInclude(result.data, finishedResponse.body);

				assert.ok(result.ok);
			});
		});

		describe('listProbes', () => {
			it('should list probes', async () => {
				const mockResponse = {
					status: 200,
					body: [{
						version: '1.0.0',
					}],
				} as const;

				fetchMock.get('/v1/probes', mockResponse);

				const result = await globalping.listProbes();

				assert.equal(result.data.length, 1);
				assert.deepOwnInclude(result.data.at(0), mockResponse.body.at(0));

				assert.ok(result.ok);
			});
		});

		describe('getLimits', () => {
			it('should get limits', async () => {
				const mockResponse = {
					status: 200,
					body: {
						rateLimit: {
							measurements: {
								create: {
									type: 'ip',
									limit: 100,
									remaining: 95,
									reset: 3599,
								},
							},
						},
					},
				} as const;

				fetchMock.get('/v1/limits', mockResponse);

				const result = await globalping.getLimits();

				assert.equal(result.data.rateLimit.measurements.create.type, 'ip');
				assert.deepOwnInclude(result.data, mockResponse.body);

				assert.ok(result.ok);
			});
		});
	});
});
