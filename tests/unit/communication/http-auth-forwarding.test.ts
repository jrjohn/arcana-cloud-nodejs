import { describe, it, expect, beforeEach, vi } from 'vitest';
import axios from 'axios';
import { HTTPServiceCommunicationImpl } from '../../../src/communication/impl/http.impl.js';
import { runWithRequestContext } from '../../../src/communication/request-context.js';

vi.mock('axios', async (orig) => {
  const actual = await orig<typeof import('axios')>();
  return { default: { ...actual.default, create: vi.fn() }, isAxiosError: actual.isAxiosError };
});
vi.mock('../../../src/utils/helpers.js', () => ({ delay: vi.fn().mockResolvedValue(undefined) }));

// Layered HTTP mode: the controller layer must forward the caller's identity so the
// service layer (which runs tokenRequired + the same ownership checks) authorizes the real caller.
describe('HTTPServiceCommunicationImpl caller-identity forwarding', () => {
  let client: { get: ReturnType<typeof vi.fn>; put: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> };
  let comm: HTTPServiceCommunicationImpl;

  beforeEach(() => {
    client = { get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() };
    vi.mocked(axios.create).mockReturnValue(client as unknown as ReturnType<typeof axios.create>);
    comm = new HTTPServiceCommunicationImpl(['http://service:3001']);
  });

  it('forwards the caller Authorization header on GET /users/:id', async () => {
    client.get.mockResolvedValue({ data: { data: { id: 7 } } });
    await runWithRequestContext({ authorization: 'Bearer caller-token', requestId: 'r1' },
      () => comm.getUserById(7));
    expect(client.get).toHaveBeenCalledWith('/api/v1/users/7',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer caller-token', 'X-Request-ID': 'r1' }) }));
  });

  it('forwards the caller Authorization header on PUT /users/:id', async () => {
    client.put.mockResolvedValue({ data: { data: { id: 7 } } });
    await runWithRequestContext({ authorization: 'Bearer caller-token' },
      () => comm.updateUser(7, { firstName: 'a' }));
    expect(client.put).toHaveBeenCalledWith('/api/v1/users/7', { firstName: 'a' },
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer caller-token' }) }));
  });

  it('sends no Authorization when there is no caller (no ambient identity)', async () => {
    client.get.mockResolvedValue({ data: { data: { id: 7 } } });
    await comm.getUserById(7);
    const cfg = client.get.mock.calls[0][1] ?? {};
    expect(cfg.headers?.Authorization).toBeUndefined();
  });

  it('maps a downstream 403 to a 403 APIException without retrying (not 500)', async () => {
    const err = Object.assign(new axios.AxiosError('forbidden'), { response: { status: 403, data: { message: 'nope' } } });
    client.get.mockRejectedValue(err);
    await expect(comm.getUserById(7)).rejects.toMatchObject({ statusCode: 403 });
    expect(client.get).toHaveBeenCalledTimes(1);
  });

  it('maps a downstream 404 to a 404 APIException', async () => {
    const err = Object.assign(new axios.AxiosError('nf'), { response: { status: 404, data: {} } });
    client.get.mockRejectedValue(err);
    await expect(comm.getUserById(7)).rejects.toMatchObject({ statusCode: 404 });
  });
});
