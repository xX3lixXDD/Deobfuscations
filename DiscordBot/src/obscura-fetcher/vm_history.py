"""Exact bounded random access to the VM's modular history recurrence."""

from array import array
from collections import OrderedDict


MODULUS = 16_777_213
MAX_HISTORY_STEPS = 32_000_000
MAX_HISTORY_ITEMS = 20_000_001
MAX_HISTORY_SEGMENTS = 128
CHECKPOINT_STRIDE = 16
MAX_HOT_ITEMS = 4096


class _Segment:
    __slots__ = ("checkpoints", "frontier", "state")

    def __init__(self, state):
        self.checkpoints = array("I", [state])
        self.frontier = 0
        self.state = state

    def __len__(self):
        return len(self.checkpoints)


class BoundedHistory:
    """Cache only required prefixes between exact zero-multiplier resets.

    At a positive index r with (multiplier + r) % MODULUS == 0, H[r]
    equals (r * increment + offset) % MODULUS independently of H[r - 1].
    Index zero is the supplied seed, including when multiplier % MODULUS == 0.
    Each segment stores sparse checkpoints and its latest state. Backward reads
    require at most fifteen recurrence steps, with a small bounded hot cache.
    Neither eviction nor repeated reads reset the aggregate work budget.
    """

    def __init__(self, seed, count, multiplier, increment, offset, *,
                 max_steps=MAX_HISTORY_STEPS, max_segments=MAX_HISTORY_SEGMENTS,
                 max_items=MAX_HISTORY_ITEMS, checkpoint_stride=CHECKPOINT_STRIDE,
                 max_hot_items=MAX_HOT_ITEMS):
        if count <= 0:
            raise ValueError("Unsupported VM history length")
        if (max_steps < 0 or max_segments < 1 or max_items < 1
                or checkpoint_stride < 1 or max_hot_items < 0):
            raise ValueError("Invalid VM history budget")
        self.count = count
        self.multiplier = multiplier
        self.increment = increment
        self.offset = offset
        self.max_steps = max_steps
        self.max_segments = max_segments
        self.max_items = max_items
        self.stride = checkpoint_stride
        self.max_hot_items = max_hot_items
        self.segments = {0: _Segment(seed)}
        self.hot = OrderedDict()
        self.computed_steps = 0
        self.cached_items = 1
        self.max_requested = 0

    def __len__(self):
        return self.cached_items

    def __call__(self, ip):
        ip = int(ip)
        if not 0 <= ip <= self.count:
            raise ValueError("History index outside declared VM range")
        if ip in self.hot:
            state = self.hot[ip]
            self.hot.move_to_end(ip)
            self.max_requested = max(self.max_requested, ip)
            return state
        anchor = max(0, ip - ((ip + self.multiplier) % MODULUS))
        segment = self.segments.get(anchor)
        target = ip - anchor
        if segment is None:
            start = 0
            work = target + 1  # Includes computing the reset anchor itself.
            added_items = target // self.stride + 1
        elif target >= segment.frontier:
            start = segment.frontier
            work = target - start
            added_items = target // self.stride + 1 - len(segment)
        else:
            start = (target // self.stride) * self.stride
            work = target - start
            added_items = 0
        if self.computed_steps + work > self.max_steps:
            raise ValueError("VM history work limit exceeded")
        if self.cached_items + added_items > self.max_items:
            raise ValueError("VM history cache limit exceeded")
        if segment is None:
            if len(self.segments) >= self.max_segments:
                raise ValueError("VM history segment limit exceeded")
            segment = _Segment((anchor * self.increment + self.offset) % MODULUS)
            self.segments[anchor] = segment
        forward = target >= segment.frontier
        state = segment.state if forward else segment.checkpoints[start // self.stride]
        for position in range(start + 1, target + 1):
            index = anchor + position
            state = (state * ((self.multiplier + index) % MODULUS)
                     + index * self.increment + self.offset) % MODULUS
            if forward and position % self.stride == 0:
                segment.checkpoints.append(state)
        if forward:
            segment.frontier = target
            segment.state = state
        self.computed_steps += work
        self.cached_items += added_items
        if self.max_hot_items:
            self.hot[ip] = state
            self.hot.move_to_end(ip)
            if len(self.hot) > self.max_hot_items:
                self.hot.popitem(last=False)
        self.max_requested = max(self.max_requested, ip)
        return state
