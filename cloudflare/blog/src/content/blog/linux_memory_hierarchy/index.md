---
title: "Surviving the RAMpocalypse: swap, zram and zswap on Linux"
description: "Why running Linux without swap is rarely optimal, and how swap, zram, zswap and even GPU memory fit together."
date: "2026-12-08"
draft: false
---

## Understanding memory

Most programmers and system administrators understand the difference between L1, L2 and L3 cache, RAM, disk and network, and the latencies involved. However, it is common for programmers, and even for some Linux system administrators, to think about memory as one homogeneous, contiguous block of RAM. While you can definitely configure your Linux server that way, it is rarely the optimal setup. To understand why, we need a basic understanding of memory, swap and memory management in Linux.

Memory in Linux consists of different kinds of pages (a page is a "block" of memory, usually 4 KiB on x86-64):

| Page type | What it is | `/proc/meminfo` | Reclaimable without swap | Reclaimable with swap | Typical share (desktop, rough) |
|---|---|---|---|---|---|
| Anonymous pages | Memory a program allocates itself (heap, stack) that is not backed by a file | `AnonPages` | No | Yes, written to swap | 30–60% |
| File pages (page cache) | Contents of files: executables, libraries, images, documents, databases | `Cached` | Yes: clean pages are dropped, dirty pages are written back to their file first | Yes, same as without swap | 20–60% |
| Shared memory | `tmpfs` (e.g. `/tmp`, `/dev/shm`) and shared memory between processes, often including GPU buffers | `Shmem` | No | Yes, written to swap | 1–10% |
| Slab memory | Kernel object caches (e.g. directory entries and inodes) | `SReclaimable`, `SUnreclaim` | Only the reclaimable part (`SReclaimable`) | Same as without swap, slab is never swapped | 2–10% |
| Kernel stacks | One stack per thread, used by the kernel | `KernelStack` | No | No | < 1% |
| Buffers | Raw block-device data such as filesystem metadata | `Buffers` | Yes | Yes, same as without swap | < 2% |

Note that `Cached` in `/proc/meminfo` also includes `Shmem`, so subtract it to see the actual file cache.

In most cases you cannot influence what an application stores in memory (unless you rewrite or patch the application or drivers). You can, however, influence how Linux deals with that memory.

## So what happens when we run out of memory?

Once you've used all your memory, Linux will kill a process to free some up, usually the one using the most memory (the kernel picks the process with the highest `oom_score`, which is mostly based on how much RAM and swap it uses). We call this an "Out Of Memory (OOM) kill". Many desktop distributions also run a userspace OOM killer such as `systemd-oomd` or `earlyoom`, which steps in earlier, before the system grinds to a halt.

An OOM kill can be very desirable. For example, the desktop application you're running might have hit a memory leak that it can never recover from.

But it can also be extremely undesirable. It could be the game you're trying to beat, the video editor that is 97% of the way through rendering the final cut of your 2-hour documentary, or the server process running a reporting job at 3 a.m., causing you to be paged.

The traditional advice has always been: if this happens to you, buy more memory and you most likely won't have to deal with it again. This was wonderful (although perhaps somewhat wasteful) advice back when RAM prices were reasonable. With current RAM prices, it is expensive advice.

In most cases, you just need to give Linux better tools to handle these kinds of workloads. This is where swap, zram, zswap and the memory of your GPU come in.

## Understanding swap

If you run Linux without swap, Linux can only reclaim file pages (and some kernel caches) from memory. Enabling swap gives Linux the ability to move other kinds of pages, most importantly anonymous pages, out of memory as well, if necessary.

The proper way to think about swap in Linux is therefore not as "emergency memory", but as "giving Linux the tools to manage memory in the way it deems optimal for your workloads". Running Linux without swap is like asking someone to run a marathon without proper shoes: they will most likely still finish, but they will definitely struggle at times.

Swap has a bit of a bad reputation, and it is absolutely true that in the older days (think Linux 4.x and the early 5.x kernels, before the reclaim rework in 5.8 and multi-generational LRU in 6.1) swap was not implemented optimally. On top of that, most computers back then had spinning hard drives. Hard drives have acceptable throughput but horrible latency: every page that has to be read back from swap costs a disk seek of several milliseconds. Once a system has to do that thousands of times, it can stall for seconds or even minutes. In some cases this got so bad that people preferred to just restart their computer.

Modern Linux offers many tools to deal with this. The most prominent are zram and zswap; a less common one is using the memory on your GPU as swap.

## zram

zram is best thought of as a compressed swap device that lives in RAM: pages that are not needed right now are compressed and kept in memory instead of being written to disk. This lets you store more data in the same amount of memory. Compression ratios of 2–3x are common, and up to 4x is possible with `zstd` on compressible data. Only the swapped-out part of memory is compressed, though, so this does not turn 8 GB of RAM into 32 GB.

Modern CPUs are extremely fast at compressing and decompressing data: even on a low-power core (think an ARM Cortex-A55), a single page takes only microseconds. However, this is no free lunch. Reading these pages back incurs a latency penalty, because the CPU has to decompress the data (and compress any data it stores in zram). That penalty is far smaller than loading data from disk, but it is still real.

The issue is not necessarily a single compression/decompression cycle. It is what happens when the system is under load. If the system is under memory pressure, you might see a lot of compression/decompression cycles in a very short period of time. If the system is also under high CPU load, the latency penalty will increase, leading to a noticeably slower system and a worse user experience.

Another reason not to use zram is that the performance of the system becomes less predictable under load. If, for example, you're running a database server, zram might not be desirable because it introduces one more factor that can affect how long it takes to answer a user query. zswap with a small pool (for example `max_pool_percent=10`) is a better fit there: the compressed part of memory stays small and bounded, and cold pages move to disk instead of piling up in RAM.

It is also important to understand that the compressed pages still live in RAM: the more you store in zram, the less memory is left for running applications uncompressed.

![8 GB of RAM with a full 4 GB zram device using about 1.3 GB of RAM, leaving about 6.7 GB uncompressed](../../../assets/images/linux_memory_hierarchy/zram.svg)

Note that the zram size you configure (for example `zram-size = ram / 2` in `zram-generator`) is the maximum amount of *uncompressed* data the device can hold, not memory that is reserved up front. The pool only grows as pages are swapped into it.

On Linux 7.0 and newer, zram can write pages to its own backing device (`backing_dev`) in compressed form, by enabling `compressed_writeback` (off by default). This reduces the CPU impact, because zram no longer has to decompress a page before writing it to disk. It does not save disk space or speed up reads, though: every page still takes a full 4 KiB block on disk and has to be decompressed after it is read back. This only applies to zram's writeback device, not to a regular swap partition next to zram.

## zswap

zswap takes a different approach. It is not a swap device of its own, but a compressed cache in front of a regular swap partition or swap file on disk. When Linux swaps out a page, zswap first tries to compress it and keep it in a RAM pool (by default at most 20% of RAM, set by `max_pool_percent`). Only when that pool is full does zswap write the least recently used pages to the swap device on disk. Since Linux 6.8, zswap can optionally write cold pages to disk proactively (`shrinker_enabled`, off by default).

![8 GB of RAM with a zswap pool of up to 1.6 GB, with the coldest pages written back to a 16 GB swap partition on disk](../../../assets/images/linux_memory_hierarchy/zswap.svg)

This has the advantage that recently swapped pages are still fast to access, while pages that haven't been touched in a long time end up on disk instead of taking up RAM. The disadvantage, of course, is that when you do need one of those pages from disk, it is far slower to load than it would have been from zram. Often this isn't an issue, as long as your workload suits it and you have a fast SSD.

Think, for example, of batch workloads. You run one task, and it finishes. Some of its data might stay in memory, depending on how the application was written. But the moment you start the next task, all of the previous task's data can safely be swapped out to disk. This frees up more memory for the next task.

As of Linux 7.4, zswap always decompresses pages before writing them to disk, so the swap on disk holds uncompressed pages. In practice this matters less than you might expect: zram's compressed writeback also stores every page in a full 4 KiB block, so reading a page back from disk costs the same disk I/O either way.

## Using the memory on your GPU

It is also possible to use the reasonably fast memory on your GPU or iGPU as swap space. The advantage is that you can make use of that memory when you aren't using it for graphics. The obvious disadvantage is that you might then not have that memory available for gaming, 3D rendering or anything else that needs it and that this is _highly_ experimental.

There are a few ways of doing this:

- The [MTD approach](https://wiki.archlinux.org/title/Swap_on_video_RAM#MTD_Kernel_Subsystem) maps the GPU memory as a block device directly. This does not work with binary drivers.
- [vramfs](https://github.com/Overv/vramfs) creates a FUSE filesystem in GPU memory via OpenCL, on which you can put a swap file. This works with any driver that supports OpenCL, but several users have reported complete system freezes under memory pressure, for example when processes the GPU driver depends on get swapped out themselves.
- [nbd-vram](https://github.com/c0dejedi/nbd-vram) and [USM](https://usm.kha333n.com/) are newer tools for NVIDIA GPUs. nbd-vram allocates VRAM through the CUDA driver and exposes it as a regular block device (via NBD) that you can use as swap.

Using the (i)GPU might be a good solution if you have a laptop with an integrated GPU whose memory allocation cannot be configured. For example, 16 GB of your 64 GB is reserved for the iGPU, you don't use the laptop for gaming, and the BIOS doesn't let you change the allocation (which unfortunately happens). In that case you might still be able to recover memory that would otherwise be wasted.

## Disk swap

Swap traditionally refers to storing unused or inactive pages on the disk drive. This is by far the most widely supported option: whatever Linux kernel you are running, it should be available to you.

The best way to summarize it: swap is better than no swap, but on its own it should be the option of last resort. If your kernel supports zram or zswap, or you can use your GPU's memory, put one of those in front of it. Note that zswap needs disk swap behind it, so the two are not alternatives.

Combining disk swap with zram does not make the disk swap compressed: pages that spill over from zram to a regular swap partition are written uncompressed. Only zram's own writeback device can hold compressed pages (see above).

## Chaining them together

| Name | Description | Latency to read a swapped-out page (rough) |
|---|---|---|
| RAM (for reference) | Uncompressed memory, nothing swapped | ~0.1 µs |
| zram | Compressed swap device inside RAM | ~2–10 µs (decompression: faster with `lz4`, slower with `zstd`) |
| zswap | Compressed cache inside RAM, with a regular swap partition or file on disk behind it | ~2–10 µs from the RAM pool; from disk ~0.1 ms (NVMe), ~0.2 ms (SATA SSD), 1 ms or more (eMMC / SD card), 5–10 ms (HDD) |
| GPU swap | Swap on the VRAM of a dedicated GPU, or on RAM reserved for the iGPU | Depends on the tool: ~9 µs per page claimed by USM, ~250 µs per single fault reported by nbd-vram; vramfs adds a FUSE round trip on top |
| Disk swap | Uncompressed pages on the disk | ~0.1 ms (NVMe), ~0.2 ms (SATA SSD), 1 ms or more (eMMC / SD card), 5–10 ms (HDD) |

zram and zswap can technically be enabled at the same time, but you shouldn't. zswap sits in front of *every* swap device, including zram, so pages would be compressed by zswap first and then, once they are evicted from the zswap pool, compressed again by zram. If you use zram, disable zswap (`zswap.enabled=0`).

What you can do is combine zram with a regular swap partition or swap file on disk. Give zram the higher swap priority (`zram-generator` uses priority 100 by default), so Linux fills zram first and only spills over to disk when zram is full. Be aware that pages which land in zram first stay there even when they become cold, while newer pages go straight to disk. zram can work around this with a [writeback device](https://docs.kernel.org/admin-guide/blockdev/zram.html#writeback) for idle pages, but that requires more manual configuration.

In most desktop scenarios, it makes sense to use zswap with a swap partition on disk as an overflow bucket. This way, the majority of your memory is accessible without any compression penalty, recently swapped pages are still quickly accessible in the compressed pool in RAM, and the coldest pages move to a relatively fast disk automatically, without the LRU inversion of zram plus disk swap. That gives you quite a large overflow capacity for workloads that can be very memory intensive, such as video rendering or compiling the Linux kernel.

So, what is the optimal approach? As always: it depends, and it depends very much on the device you're running on. If you have a very fast NVMe drive, you should probably look into zswap. It keeps recently swapped pages compressed in RAM and lets the kernel move pages it no longer uses to disk, while the rest of your memory stays uncompressed. In most cases, this gives you the best experience.

| Scenario | Memory | Storage | Recommended config | Motivation |
|---|---|---|---|---|
| Linux handheld (e.g. TrimUI Smart Pro, Powkiddy X55) | 1–2 GB | SD card | zram 30% of RAM, no disk swap | Store the UI and inactive background processes in zram so that more memory is available for the game |
| Single-board computer / mini server | 512 MB–4 GB | SD card or eMMC | zram 50–100% of RAM, no disk swap | SD cards and eMMC are slow and wear out quickly; keep swap in RAM and accept an OOM kill over thrashing the card |
| Laptop with dedicated GPU | 16 GB + 8 GB VRAM | NVMe SSD | 8 GB VRAM swap (higher priority) + zswap + disk swap | Beware that using VRAM is experimental, but if it works it's as close to "free" memory as we're going to get: a 50% upgrade. zswap and disk swap act as the fallback |
| Desktop office use | 8 GB | eMMC or slow SATA SSD | zram 4 GB (50%), no disk swap | Allow overspill into fast zram at the cost of a moderate latency penalty, instead of waiting on slow storage |
| Desktop workstation | 32 GB | NVMe SSD | zswap + 32 GB disk swap | Recently swapped pages stay compressed in RAM, while cold pages from memory-intensive workloads (compiling, video editing, etc.) move to fast NVMe |
| Gaming PC | 16 GB | NVMe SSD | zswap + 8 GB disk swap | Allow the device to move the desktop and browser to disk while playing games |
| Database server | 64 GB | NVMe SSD | zswap (small pool, `max_pool_percent=10`) + 16 GB disk swap | Keep latency predictable and let the system move unused data to disk, keeping as much fast memory available for the database as possible |
| Server, batch workloads | 64 GB | SATA or NVMe SSD | zswap + 16 GB disk swap | Batch workloads are not latency-sensitive; the previous batch's pages go cold and are written to disk, making room for the current one |

## Sources

- [In Defence of SWAP](https://chrisdown.name/2018/01/02/in-defence-of-swap.html)
- [Debunking zswap and zram myths](https://chrisdown.name/2026/03/24/zswap-vs-zram-when-to-use-what.html)
- [Your GPU's spare memory, as fast swap](https://usm.kha333n.com/)
- [Swap on video RAM](https://wiki.archlinux.org/title/Swap_on_video_RAM)
- [nbd-vram](https://github.com/c0dejedi/nbd-vram)
