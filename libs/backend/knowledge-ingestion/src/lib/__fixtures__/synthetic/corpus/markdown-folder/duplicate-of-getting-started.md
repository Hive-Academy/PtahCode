---
title: Getting started (copy)
date: 2026-03-14
version: 2.1
origin: unknown
---

# Getting started with the Widget platform

The Widget platform turns a stream of events into a ranked feed. This guide
takes a new integrator from an empty project to a first ranked response.

## Install the client

Add the client package and set the endpoint. The client refuses to start
without an endpoint, which is deliberate: a silent default would send events
to the wrong region.

## Send a first event

An event needs a `subject`, a `kind` and a timestamp in milliseconds. The
platform rejects an event without a subject, because the ranker has nothing to
group on.

## Read the ranked feed

The feed endpoint returns at most fifty entries. Ask for more and it returns
fifty and a cursor; it never returns a partial page without one.

## One extra section the original does not have

This paragraph is the only difference, so the pair is a near-duplicate rather
than an exact one: the original is contained in this file.
