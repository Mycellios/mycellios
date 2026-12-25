"""Bounded prompt ingestion shared with the engine's cancellation contract."""


class GenerationCancelledError(RuntimeError):
    pass


def consume_prefill(runner, config, request, cancelled, sequence, known=0):
    """Populate KV with leading chunks, leaving one nonempty tail to project.

    The ``sequence`` has the first ``known`` tokens already. Before each chunk,
    and before the tail, it yields the tokens that are still to be read. No
    other stage waits for a chunk here, so all of them are as large as they may be.
    """
    current = request.input_ids[:, known:]
    yield current.shape[1]
    chunk_tokens = config.prefill_chunk_tokens
    if chunk_tokens > 0:
        chunk_tokens = config.max_prefill_chunk_tokens or chunk_tokens
    if chunk_tokens <= 0 or current.shape[1] <= chunk_tokens:
        return current
    forward = getattr(runner, "forward_ids", None)
    if not callable(forward):
        raise RuntimeError("single-stage runner cannot prefill token chunks")
    offset = 0
    while current.shape[1] - offset > chunk_tokens:
        if cancelled.is_set():
            raise GenerationCancelledError(f"generation {request.client_id} was cancelled")
        forward(sequence, current[:, offset : offset + chunk_tokens])
        offset += chunk_tokens
        yield current.shape[1] - offset
    return current[:, offset:]


def begin_request(runner, request_id, source_request_id=None, tokens=0):
    """Start a request empty, or with the first tokens that another one read."""
    if source_request_id is None:
        runner.begin(request_id)
        return
    begin_from = getattr(runner, "begin_from", None)
    if not callable(begin_from):
        raise ValueError("stage runner cannot begin a request from another one")
    begin_from(request_id, source_request_id, tokens)
